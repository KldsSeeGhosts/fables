import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CaptainId,
  clampManagedRuntimeMode,
  DEFAULT_SERVER_SETTINGS,
  type Captain,
  type CaptainAvatar as Avatar,
  type CaptainKind,
  type CaptainReportPolicy,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT, useMessages, T } from "gt-react";
import { useId, useRef, useState } from "react";

import { isDuetShellEnabled } from "../../hooks/duetShell";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { EnvironmentLifetimeNote } from "../EnvironmentLifetimeBadge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useCaptainAvatarLabels } from "./captainAvatarLabels";
import { CaptainAvatar, randomCaptainAvatar } from "./CaptainAvatar";
import {
  captainEmblemOf,
  captainPaletteOf,
  DUET_EMBLEM_ORDER,
  DUET_PALETTE_ORDER,
  DUET_PALETTE_SWATCH,
  DUET_PICKER,
  duetAvatar,
  normalizeCaptainAvatar,
} from "@t3tools/client-runtime/state/captain-palette";
import { CaptainReportPolicyPicker } from "./CaptainReportPolicyPicker";
import { CaptainScope } from "./CaptainScope";
import { CaptainScopeOwners } from "./CaptainScopeOwners";
import type { CaptainProfileFocus, CaptainProfileSection } from "./CaptainBriefPanel";
import { CaptainDocuments } from "./CaptainDocuments";
import { CaptainEarlierConversations } from "./CaptainEarlierConversations";
import { CaptainMemories } from "./CaptainMemories";
import { captainCommandError, useCaptains } from "./useCaptain";
import { useRightPanelStore } from "../../rightPanelStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  buildDuetFirstPrompt,
  duetStarterTemplates,
  type DuetStarterTemplateId,
} from "@t3tools/client-runtime/duet-onboarding";

type Destination = { readonly id: EnvironmentId; readonly label: string };

export function CaptainEditorDialog({
  destination,
  destinations,
  captain,
  initialSection = "profile",
  initialFocus,
  onClose,
  onSave,
}: {
  destination: Destination;
  destinations?: ReadonlyArray<Destination>;
  captain?: Captain;
  /** Which section an existing Duet's dialog opens on. */
  initialSection?: CaptainProfileSection;
  /** In the Memory section, the document editor or list to open first. */
  initialFocus?: CaptainProfileFocus | undefined;
  onClose: () => void;
  onSave: (environmentId: EnvironmentId, captain: Captain) => void;
}) {
  const gt = useGT();
  const templates = duetStarterTemplates(useMessages());
  const isDuet = isDuetShellEnabled();
  const fieldId = useId();
  const roleInputRef = useRef<HTMLInputElement>(null);
  const [environmentId, setEnvironmentId] = useState(destination.id);
  const [captainId] = useState(() => CaptainId.make(randomUUID()));
  const kind: CaptainKind = captain?.kind ?? "duet";
  const isChorus = kind === "chorus";
  const [nameDraft, setName] = useState(captain?.name);
  const name = nameDraft ?? (isChorus ? "Chorus" : "");
  const [role, setRole] = useState(captain?.role ?? "");
  const [instructions, setInstructions] = useState(captain?.instructions ?? "");
  const [initialDuetAvatar] = useState(randomCaptainAvatar);
  const [avatarDraft, setAvatar] = useState<Avatar | undefined>(() =>
    captain ? normalizeCaptainAvatar(captain.avatar, captain.kind) : undefined,
  );
  const avatar: Avatar = avatarDraft ?? (isChorus ? duetAvatar("orb", "plum") : initialDuetAvatar);
  const [reportPolicy, setReportPolicy] = useState<CaptainReportPolicy>(
    captain?.reportPolicy ?? "react",
  );
  const [coordinatorOnly, setCoordinatorOnly] = useState(captain?.coordinatorOnly ?? true);
  const [inlineEditsEnabled, setInlineEditsEnabled] = useState(
    captain?.inlineEditsEnabled ?? false,
  );
  const [scopedProjectIds, setScope] = useState<ReadonlyArray<ProjectId>>(
    captain?.scopedProjectIds ?? [],
  );
  const [section, setSection] = useState<CaptainProfileSection>(initialSection);
  const [templateId, setTemplateId] = useState<DuetStarterTemplateId | null>(null);
  const onboarding = captain === undefined && !isChorus;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canCreate = useAtomValue(serverEnvironment.createCaptain.permissionAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateCaptain.permissionAtom(environmentId));
  const create = useAtomCommand(serverEnvironment.createCaptain, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateCaptain, { reportFailure: false });
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const hostAvailable = useEnvironment(environmentId)?.connection.phase === "connected";
  const canSave = hostAvailable && (captain === undefined ? canCreate : canUpdate);
  const { emblems: emblemLabels, palettes: paletteLabels } = useCaptainAvatarLabels();
  const avatarEmblem = captainEmblemOf(avatar);
  const avatarPalette = captainPaletteOf(avatar);

  const save = async () => {
    if (!canSave || saving || !name.trim()) return;
    const profile = {
      name: name.trim(),
      role: role.trim(),
      instructions,
      avatar,
      scopedProjectIds: isChorus ? [] : scopedProjectIds,
      coordinatorOnly: isChorus ? true : coordinatorOnly,
      inlineEditsEnabled: !isChorus && inlineEditsEnabled,
      reportPolicy: isChorus ? ("react" as const) : reportPolicy,
    };
    setError(null);
    setSaving(true);
    const result = await (async () => {
      if (captain !== undefined) {
        return update({ environmentId, input: { captainId: captain.id, ...profile } });
      }
      const project = projects.find(({ id }) => id === profile.scopedProjectIds[0]) ?? null;
      const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
      const defaults = resolveProjectSettings(settings, project?.id ?? null, project).settings;
      const modelSelection =
        defaults.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(
          config?.providers ?? [],
          settings,
          project?.id ?? null,
        );
      if (modelSelection === null) return null;
      return create({
        environmentId,
        input: {
          ...profile,
          kind,
          captainId,
          modelSelection,
          runtimeMode:
            clampManagedRuntimeMode(config?.managedPolicy, defaults.defaultRuntimeMode) ??
            defaults.defaultRuntimeMode,
          interactionMode: "default",
          creationSource: "web",
        },
      });
    })();
    setSaving(false);
    if (result === null) {
      setError(
        kind === "chorus"
          ? gt("Configure a model on this environment before creating a Chorus.")
          : gt("Configure a model on this environment before creating a Duet."),
      );
    } else if (result._tag === "Failure") {
      setError(
        captainCommandError(
          result,
          kind === "chorus" ? gt("Could not save Chorus.") : gt("Could not save Duet."),
        ),
      );
    } else if (captain === undefined && isChorus && result.value.kind !== "chorus") {
      setError(gt("This machine created a Duet. Update it before creating a Chorus."));
    } else {
      if (onboarding) {
        useComposerDraftStore
          .getState()
          .setPrompt(
            scopeThreadRef(environmentId, result.value.primaryThreadId),
            buildDuetFirstPrompt({ environmentId, captain: result.value, projects, templateId }),
          );
      }
      onSave(environmentId, result.value);
    }
  };

  const showEnvironment =
    captain === undefined && destinations !== undefined && destinations.length > 1;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup
        className="sm:max-w-lg"
        initialFocus={initialFocus === "role" ? roleInputRef : undefined}
      >
        <div className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>
              {captain === undefined ? (
                <T>New Duet</T>
              ) : isChorus ? (
                <T>Edit Chorus</T>
              ) : (
                <T>Edit Duet</T>
              )}
            </DialogTitle>
            <DialogDescription>
              {kind === "chorus" ? (
                <T>
                  A Chorus reads every Duet in the fleet, routes work to the Duet that owns it, and
                  keeps no project state of its own.
                </T>
              ) : (
                <T>A Duet keeps its own conversation, memories, and documents across sessions.</T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {captain !== undefined ? (
              <ToggleGroup
                aria-label={gt("Duet customization section")}
                value={[section]}
                onValueChange={(value) => {
                  if (value[0] === "profile" || value[0] === "memory") setSection(value[0]);
                }}
              >
                <Toggle value="profile">
                  <T>Profile</T>
                </Toggle>
                <Toggle value="memory">
                  <T>Memory</T>
                </Toggle>
              </ToggleGroup>
            ) : null}
            <div className={section === "profile" ? "space-y-4" : "hidden"}>
              {onboarding ? (
                <>
                  <div className="flex flex-col items-center gap-3">
                    <CaptainAvatar
                      key={`${avatarEmblem}:${avatarPalette}`}
                      avatar={avatar}
                      kind={kind}
                      size="profile"
                      animateOnMount
                    />
                    <Input
                      id={`${fieldId}-name`}
                      aria-label={gt("Name")}
                      required
                      autoFocus
                      maxLength={80}
                      placeholder={gt("Name your Duet")}
                      value={name}
                      disabled={saving}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                  <div className="grid gap-3">
                    <div className="grid gap-1.5">
                      <span className="text-label">{isDuet ? <T>Creature</T> : <T>Emblem</T>}</span>
                      <ToggleGroup
                        aria-label={gt("Avatar emblem")}
                        variant="default"
                        size="compact"
                        detached
                        className="flex w-full flex-wrap"
                        value={[avatar.preset]}
                        disabled={saving}
                        onValueChange={(value) => {
                          const emblem = DUET_EMBLEM_ORDER.find(
                            (entry) => DUET_PICKER.emblems[entry] === value[0],
                          );
                          if (emblem) setAvatar({ ...avatar, preset: DUET_PICKER.emblems[emblem] });
                        }}
                      >
                        {DUET_EMBLEM_ORDER.map((emblem) => (
                          <Toggle
                            key={emblem}
                            value={DUET_PICKER.emblems[emblem]}
                            aria-label={emblemLabels[emblem]}
                            title={emblemLabels[emblem]}
                          >
                            <CaptainAvatar
                              avatar={{ ...avatar, preset: DUET_PICKER.emblems[emblem] }}
                              size="picker"
                            />
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                    <div className="grid gap-1.5">
                      <span className="text-label">
                        <T>Color</T>
                      </span>
                      <ToggleGroup
                        aria-label={gt("Avatar color")}
                        variant="default"
                        size="compact"
                        detached
                        className="flex w-full flex-wrap"
                        value={[avatarPalette]}
                        disabled={saving}
                        onValueChange={(value) => {
                          const palette = DUET_PALETTE_ORDER.find((entry) => entry === value[0]);
                          if (palette) setAvatar(duetAvatar(avatarEmblem, palette));
                        }}
                      >
                        {DUET_PALETTE_ORDER.map((palette) => (
                          <Toggle
                            key={palette}
                            value={palette}
                            aria-label={paletteLabels[palette]}
                            title={paletteLabels[palette]}
                          >
                            <span
                              aria-hidden
                              className="size-3.5 rounded-full ring-1 ring-border"
                              style={{ backgroundColor: DUET_PALETTE_SWATCH[palette].ink }}
                            />
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    <span id={`${fieldId}-template`} className="text-label">
                      <T>Start from</T>
                    </span>
                    <ToggleGroup
                      aria-labelledby={`${fieldId}-template`}
                      variant="outline"
                      size="sm"
                      detached
                      className="flex w-full flex-wrap"
                      value={templateId === null ? [] : [templateId]}
                      disabled={saving}
                      onValueChange={(value) => {
                        const template = templates.find((entry) => entry.id === value[0]);
                        setTemplateId(template?.id ?? null);
                        if (template) {
                          setRole(template.role);
                          setInstructions(template.instructions);
                        }
                      }}
                    >
                      {templates.map((template) => (
                        <Toggle key={template.id} value={template.id}>
                          {template.label}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                    <p className="text-meta text-muted-foreground">
                      <T>A template fills in the role and instructions. You can change both.</T>
                    </p>
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor={`${fieldId}-role`} className="text-label">
                      <T>Role</T>{" "}
                      <span className="text-muted-foreground">
                        <T>(optional)</T>
                      </span>
                    </label>
                    <Input
                      ref={roleInputRef}
                      id={`${fieldId}-role`}
                      maxLength={120}
                      placeholder={gt("e.g. Release manager")}
                      value={role}
                      disabled={saving}
                      onChange={(event) => setRole(event.target.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor={`${fieldId}-instructions`} className="text-label">
                      <T>Instructions</T>
                    </label>
                    <Textarea
                      id={`${fieldId}-instructions`}
                      rows={5}
                      maxLength={16_000}
                      placeholder={gt(
                        "What this Duet is responsible for, how it should work, and when to check in with you.",
                      )}
                      value={instructions}
                      disabled={saving}
                      onChange={(event) => setInstructions(event.target.value)}
                    />
                  </div>
                  <section className="grid gap-3 rounded-lg border border-border p-3">
                    <div className="grid gap-1">
                      <h3 className="text-label">
                        <T>Where it works</T>
                      </h3>
                      <p className="text-meta text-muted-foreground">
                        <T>
                          Its conversation, memory, and Solos live on the host you pick. Projects
                          decide where it can hand off work.
                        </T>
                      </p>
                    </div>
                    {showEnvironment ? (
                      <div className="grid gap-1.5">
                        <label htmlFor={`${fieldId}-environment`} className="text-label">
                          <T>Environment</T>
                        </label>
                        <Select
                          value={environmentId}
                          items={destinations.map(({ id, label }) => ({ value: id, label }))}
                          onValueChange={(value) => {
                            if (value === null) return;
                            setEnvironmentId(value);
                            setScope([]);
                          }}
                          disabled={saving}
                        >
                          <SelectTrigger id={`${fieldId}-environment`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {destinations.map(({ id, label }) => (
                              <SelectItem key={id} value={id}>
                                {label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        <EnvironmentLifetimeNote environmentId={environmentId} />
                      </div>
                    ) : (
                      <div className="grid gap-1.5">
                        <div className="text-label">
                          {gt("Run on: {environment}", { environment: destination.label })}
                        </div>
                        <EnvironmentLifetimeNote environmentId={environmentId} />
                      </div>
                    )}
                    <CaptainScope
                      projects={projects}
                      selected={scopedProjectIds}
                      disabled={saving}
                      onChange={setScope}
                    />
                  </section>
                  <div className="flex items-start justify-between gap-4">
                    <div className="grid gap-1">
                      <span className="text-label">
                        <T>Delegate the work</T>
                      </span>
                      <p className="text-meta text-muted-foreground">
                        <T>
                          Coordinates Solos and their reports. Turn off to let this Duet edit
                          directly.
                        </T>
                      </p>
                    </div>
                    <Switch
                      aria-label={gt("Delegate the work")}
                      checked={coordinatorOnly}
                      disabled={saving}
                      onCheckedChange={setCoordinatorOnly}
                    />
                  </div>
                  {coordinatorOnly ? (
                    <DuetInlineEditsSwitch
                      checked={inlineEditsEnabled}
                      disabled={saving}
                      onChange={setInlineEditsEnabled}
                    />
                  ) : null}
                  <div className="grid gap-2">
                    <span id={`${fieldId}-report-policy`} className="text-label">
                      <T>When a delegated task finishes</T>
                    </span>
                    <CaptainReportPolicyPicker
                      labelledBy={`${fieldId}-report-policy`}
                      value={reportPolicy}
                      disabled={saving}
                      onChange={setReportPolicy}
                    />
                  </div>
                  <p className="text-meta text-muted-foreground">
                    <T>
                      After it is created, a first message waits in its composer for you to review
                      and send.
                    </T>
                  </p>
                </>
              ) : (
                <>
                  {showEnvironment ? (
                    <div className="grid gap-1.5">
                      <label htmlFor={`${fieldId}-environment`} className="text-label">
                        <T>Environment</T>
                      </label>
                      <Select
                        value={environmentId}
                        items={destinations.map(({ id, label }) => ({ value: id, label }))}
                        onValueChange={(value) => {
                          if (value === null) return;
                          setEnvironmentId(value);
                          setScope([]);
                        }}
                        disabled={saving}
                      >
                        <SelectTrigger id={`${fieldId}-environment`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {destinations.map(({ id, label }) => (
                            <SelectItem key={id} value={id}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <EnvironmentLifetimeNote environmentId={environmentId} />
                    </div>
                  ) : captain === undefined ? (
                    <div className="grid gap-1.5">
                      <div className="text-label">
                        {gt("Run on: {environment}", { environment: destination.label })}
                      </div>
                      <EnvironmentLifetimeNote environmentId={environmentId} />
                    </div>
                  ) : null}
                  <div className="flex items-start gap-3">
                    <div className="flex size-16 shrink-0 items-center justify-center">
                      <CaptainAvatar
                        key={`${avatarEmblem}:${avatarPalette}`}
                        avatar={avatar}
                        kind={kind}
                        size="profile"
                        animateOnMount
                      />
                    </div>
                    <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                      <div className="grid min-w-0 gap-1.5">
                        <label htmlFor={`${fieldId}-name`} className="text-label">
                          <T>Name</T>
                        </label>
                        <Input
                          id={`${fieldId}-name`}
                          required
                          autoFocus={initialFocus !== "role"}
                          maxLength={80}
                          placeholder={gt("e.g. Atlas")}
                          value={name}
                          disabled={saving}
                          onChange={(event) => setName(event.target.value)}
                        />
                      </div>
                      <div className="grid min-w-0 gap-1.5">
                        <label htmlFor={`${fieldId}-role`} className="text-label">
                          <T>Role</T>{" "}
                          <span className="text-muted-foreground">
                            <T>(optional)</T>
                          </span>
                        </label>
                        <Input
                          ref={roleInputRef}
                          id={`${fieldId}-role`}
                          maxLength={120}
                          placeholder={gt("e.g. Release manager")}
                          value={role}
                          disabled={saving}
                          onChange={(event) => setRole(event.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="grid gap-3">
                    <div className="grid gap-1.5">
                      <span className="text-label">{isDuet ? <T>Creature</T> : <T>Emblem</T>}</span>
                      <ToggleGroup
                        aria-label={gt("Avatar emblem")}
                        variant="default"
                        size="compact"
                        detached
                        className="flex w-full flex-wrap"
                        value={[avatar.preset]}
                        disabled={saving}
                        onValueChange={(value) => {
                          const emblem = DUET_EMBLEM_ORDER.find(
                            (entry) => DUET_PICKER.emblems[entry] === value[0],
                          );
                          if (emblem) setAvatar({ ...avatar, preset: DUET_PICKER.emblems[emblem] });
                        }}
                      >
                        {DUET_EMBLEM_ORDER.map((emblem) => (
                          <Toggle
                            key={emblem}
                            value={DUET_PICKER.emblems[emblem]}
                            aria-label={emblemLabels[emblem]}
                            title={emblemLabels[emblem]}
                          >
                            <CaptainAvatar
                              avatar={{ ...avatar, preset: DUET_PICKER.emblems[emblem] }}
                              size="picker"
                            />
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                    <div className="grid gap-1.5">
                      <span className="text-label">
                        <T>Color</T>
                      </span>
                      <ToggleGroup
                        aria-label={gt("Avatar color")}
                        variant="default"
                        size="compact"
                        detached
                        className="flex w-full flex-wrap"
                        value={[avatarPalette]}
                        disabled={saving}
                        onValueChange={(value) => {
                          const palette = DUET_PALETTE_ORDER.find((entry) => entry === value[0]);
                          if (palette) setAvatar(duetAvatar(avatarEmblem, palette));
                        }}
                      >
                        {DUET_PALETTE_ORDER.map((palette) => (
                          <Toggle
                            key={palette}
                            value={palette}
                            aria-label={paletteLabels[palette]}
                            title={paletteLabels[palette]}
                          >
                            <span
                              aria-hidden
                              className="size-3.5 rounded-full ring-1 ring-border"
                              style={{ backgroundColor: DUET_PALETTE_SWATCH[palette].ink }}
                            />
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor={`${fieldId}-instructions`} className="text-label">
                      <T>Instructions</T>
                    </label>
                    <Textarea
                      id={`${fieldId}-instructions`}
                      rows={5}
                      maxLength={16_000}
                      placeholder={gt(
                        "What this Duet is responsible for, how it should work, and when to check in with you.",
                      )}
                      value={instructions}
                      disabled={saving}
                      onChange={(event) => setInstructions(event.target.value)}
                    />
                  </div>
                  {kind === "chorus" ? null : (
                    <>
                      <div className="flex items-start justify-between gap-4">
                        <div className="grid gap-1">
                          <span className="text-label">
                            <T>Delegate the work</T>
                          </span>
                          <p className="text-meta text-muted-foreground">
                            <T>
                              Coordinates Solos and their reports. Turn off to let this Duet edit
                              directly.
                            </T>
                          </p>
                        </div>
                        <Switch
                          aria-label={gt("Delegate the work")}
                          checked={coordinatorOnly}
                          disabled={saving}
                          onCheckedChange={setCoordinatorOnly}
                        />
                      </div>
                      {coordinatorOnly ? (
                        <DuetInlineEditsSwitch
                          checked={inlineEditsEnabled}
                          disabled={saving}
                          onChange={setInlineEditsEnabled}
                        />
                      ) : null}
                      <CaptainScope
                        projects={projects}
                        selected={scopedProjectIds}
                        disabled={saving}
                        onChange={setScope}
                      />
                      {captain !== undefined ? (
                        <CaptainScopeOwners
                          environmentId={environmentId}
                          projects={projects}
                          selected={scopedProjectIds}
                        />
                      ) : null}
                      <div className="grid gap-2">
                        <span id={`${fieldId}-report-policy`} className="text-label">
                          <T>When a delegated task finishes</T>
                        </span>
                        <CaptainReportPolicyPicker
                          labelledBy={`${fieldId}-report-policy`}
                          value={reportPolicy}
                          disabled={saving}
                          onChange={setReportPolicy}
                        />
                      </div>
                    </>
                  )}
                </>
              )}
              {!hostAvailable ? (
                <p role="status" className="text-body text-muted-foreground">
                  <T>This host is unavailable.</T>
                </p>
              ) : null}
              {error !== null ? (
                <p role="alert" className="text-body text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </div>
            {section === "memory" && captain !== undefined ? (
              <CaptainMemorySection
                captain={captain}
                environmentId={environmentId}
                initialFocus={initialFocus}
                onClose={onClose}
              />
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
              {section === "memory" ? <T>Close</T> : <T>Cancel</T>}
            </Button>
            {section === "profile" ? (
              <Button
                type="button"
                disabled={saving || !canSave || !name.trim()}
                onClick={() => void save()}
              >
                {captain === undefined ? <T>Create Duet</T> : <T>Save changes</T>}
              </Button>
            ) : null}
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function DuetInlineEditsSwitch({
  checked,
  disabled,
  onChange,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-1">
        <span className="text-label">
          <T>Allow small edits</T>
        </span>
        <p className="text-meta text-muted-foreground">
          <T>Lets this coordinating Duet handle small edits in its own verified worktree.</T>
        </p>
      </div>
      <Switch
        aria-label={gt("Allow small edits")}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function CaptainMemorySection({
  captain,
  environmentId,
  initialFocus,
  onClose,
}: {
  readonly captain: Captain;
  readonly environmentId: EnvironmentId;
  readonly initialFocus: CaptainProfileFocus | undefined;
  readonly onClose: () => void;
}) {
  const hostAvailable = useEnvironment(environmentId)?.connection.phase === "connected";
  const details = useCaptains(environmentId, captain.id);
  // captainsLive never completes, so `isPending` stays true after the first snapshot arrives.
  if (details.data == null) {
    return (
      <p className="text-body text-muted-foreground">
        {!hostAvailable ? (
          <T>This host is unavailable.</T>
        ) : details.error === null ? (
          <T>Loading memory…</T>
        ) : (
          <T>Memory could not be loaded.</T>
        )}
      </p>
    );
  }
  return (
    <div className="grid gap-5">
      <p className="text-body text-muted-foreground">
        <T>
          Memory tells this Duet what to carry into new conversations. Documents shape its work,
          memories are facts it can recall, and earlier conversations are read-only history.
        </T>
      </p>
      <section className="grid gap-2">
        <h3 className="text-label">
          <T>Documents</T>
        </h3>
        <CaptainDocuments
          details={{ captain, documents: details.data.documents }}
          environmentId={environmentId}
          initialEditing={
            initialFocus === "memories" || initialFocus === "role" ? undefined : initialFocus
          }
        />
      </section>
      <section
        className="grid gap-2"
        ref={
          initialFocus === "memories"
            ? (node) => node?.scrollIntoView({ block: "start" })
            : undefined
        }
      >
        <h3 className="text-label">
          <T>Memories</T>
        </h3>
        <CaptainMemories
          captainId={captain.id}
          environmentId={environmentId}
          memories={details.data.memories}
        />
      </section>
      <section className="grid gap-2">
        <h3 className="text-label">
          <T>Earlier conversations</T>
        </h3>
        {captain.earlierThreadIds.length === 0 ? (
          <p className="text-meta text-muted-foreground">
            <T>No earlier conversations yet.</T>
          </p>
        ) : (
          <CaptainEarlierConversations
            captain={captain}
            environmentId={environmentId}
            onOpen={(threadId) => {
              useRightPanelStore
                .getState()
                .openThread(scopeThreadRef(environmentId, captain.primaryThreadId), threadId);
              onClose();
            }}
          />
        )}
      </section>
    </div>
  );
}
