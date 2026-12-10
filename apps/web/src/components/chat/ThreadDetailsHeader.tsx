import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { formatModelSlugName, resolveProviderModelSelection } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  EllipsisIcon,
  MessageSquareTextIcon,
  TriangleAlertIcon,
  XIcon,
  WifiOffIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { useProjects, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { textDirection } from "~/textDirection";
import { CaptainAvatar } from "../captains/CaptainAvatar";
import { useCaptain } from "../captains/useCaptain";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { describeComposerEffort } from "./ComposerModelEffort";
import { useDuetThreadStatus } from "./DuetThreadStatus";
import type { DuetOrbState } from "./duetStatus.logic";
import { ModelPickerContent } from "./ModelPickerContent";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SoloMoon } from "./SoloMoon";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";

const STATUS_DOT = {
  idle: "bg-dim-foreground",
  working: "bg-(--duet-working,var(--primary))",
  waiting: "bg-(--duet-needs-input,var(--warning-foreground))",
  failed: "bg-error-foreground",
  offline: "bg-dim-foreground",
} satisfies Record<DuetOrbState, string>;

const BADGES = {
  working: [EllipsisIcon, "bg-(--duet-working,var(--primary))"],
  waiting: [TriangleAlertIcon, "bg-(--duet-needs-input,var(--warning-foreground))"],
  failed: [XIcon, "bg-error-foreground"],
  offline: [WifiOffIcon, "bg-dim-foreground"],
  idle: null,
} as const;

/**
 * Who the details belong to, at the top of every thread's pane: a Duet's creature, a Solo's
 * moon or a thread's provider, then its name and status.
 */
export function ThreadDetailsIdentity({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const captain = useCaptain(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const { state } = useDuetThreadStatus(threadRef);
  const provider = useThreadProvider(threadRef);
  const solo = shell?.lineage?.relationshipToParent === "subagent";
  const name = captain?.name ?? shell?.title ?? gt`Thread`;
  const label = {
    idle: gt({ context: "Duet status" })`Ready`,
    working: gt({ context: "Duet status" })`Working`,
    waiting: gt({ context: "Duet status" })`Needs you`,
    failed: gt({ context: "Duet status" })`Failed`,
    offline: gt({ context: "Duet status" })`Offline`,
  }[state];
  const badge = BADGES[state];
  const BadgeIcon = badge?.[0] ?? CheckIcon;
  let avatar: ReactNode;
  if (captain) {
    avatar = (
      <CaptainAvatar
        avatar={captain.avatar}
        kind={captain.kind}
        size="compactProfile"
        captainId={captain.id}
        state={
          state === "waiting"
            ? "waiting"
            : state === "working" || state === "failed" || state === "offline"
              ? state
              : "idle"
        }
      />
    );
  } else if (solo) {
    avatar = (
      <SoloMoon
        driver={provider?.driverKind ?? null}
        state={soloMoonState(
          state === "working"
            ? "working"
            : state === "waiting"
              ? "needs-input"
              : state === "failed"
                ? "failed"
                : state === "offline"
                  ? "offline"
                  : "ready",
        )}
        disc
        size={34}
        className="size-[34px]"
      />
    );
  } else {
    avatar = (
      <span
        aria-hidden
        data-details-identity-tile=""
        className="grid size-[34px] place-items-center rounded-card-inner text-muted-foreground"
      >
        {provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driverKind}
            displayName={provider.displayName}
          />
        ) : (
          <MessageSquareTextIcon className="size-4" />
        )}
      </span>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5" data-details-identity="">
      <span className="relative grid shrink-0 place-items-center">
        {avatar}
        {captain && badge ? (
          <span
            aria-hidden
            className={cn(
              "absolute -end-1 -bottom-0.5 grid size-3.5 place-items-center rounded-full text-white ring-2 ring-(--details-identity-ring,var(--background))",
              badge[1],
            )}
          >
            <BadgeIcon className="size-2.5" />
          </span>
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <h2
          dir={textDirection(name)}
          className="truncate text-label leading-5 text-strong-foreground [--text-label--font-weight:600]"
        >
          {name}
        </h2>
        <p
          className="flex min-w-0 items-center gap-1.5 text-meta leading-4 text-muted-foreground"
          role="status"
        >
          {solo ? (
            <span className="shrink-0 rounded-full bg-(--details-chip-fill,var(--duet-card)) px-1.5 text-caption leading-4 text-foreground">
              {gt({ context: "kind of thread in its details header" })`Solo`}
            </span>
          ) : null}
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[state])} />
          <span className="truncate">{label}</span>
        </p>
      </div>
    </div>
  );
}

function useThreadProvider(threadRef: ScopedThreadRef) {
  const shell = useQuietThreadShell(threadRef);
  const providers = useEnvironmentProviders().get(threadRef.environmentId);
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const entries = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(providers ?? []),
    settings,
    shell?.projectId ?? null,
  );
  const instanceId = shell?.modelSelection?.instanceId ?? shell?.providerInstanceId;
  return entries.find((entry) => entry.instanceId === instanceId);
}

/**
 * The tinted card under the identity: the context window, a Duet's briefing, and the model.
 * `meters` are the usage rows the details already render.
 */
export function ThreadDetailsHeaderCard({
  threadRef,
  meters,
}: {
  threadRef: ScopedThreadRef;
  meters: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2" data-details-header-card="">
      {meters ? (
        <div
          data-details-meters=""
          className="grid grid-cols-[1rem_minmax(0,max-content)_minmax(min-content,1fr)] gap-x-2.5 rounded-2xl py-0.5 ps-3 pe-2 empty:hidden"
        >
          {meters}
        </div>
      ) : null}
      <ThreadModelChip threadRef={threadRef} />
    </div>
  );
}

/** The thread's model as a chip that opens the model picker, as the composer's does. */
function ThreadModelChip({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const thread = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const providers = useEnvironmentProviders().get(threadRef.environmentId);
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const project = useProjects().find(
    (item) => item.environmentId === threadRef.environmentId && item.id === thread?.projectId,
  );
  const [open, setOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const apply = useApplyThreadModelPick();
  const configured = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(providers ?? []),
    settings,
    thread?.projectId ?? null,
  );
  const selection =
    thread?.modelSelection && resolveProviderModelSelection(thread.modelSelection, configured);
  if (!selection) return null;
  const selected = configured.find((entry) => entry.instanceId === selection.instanceId);
  const model = selected?.models.find((candidate) => candidate.slug === selection.model);
  const effort = selected
    ? describeComposerEffort(
        {
          provider: selected.driverKind,
          instanceId: selected.instanceId,
          model: selection.model,
          models: selected.models,
          modelOptions: selection.options,
          threadRef,
        },
        "label",
        "sm",
        m,
      ).detail
    : null;
  const disabled = !canOperate || configured.length === 0;
  const pill = (
    <button
      type="button"
      // oxlint-disable-next-line t3code/no-styled-raw-controls -- The model chip sits inline under the thread's name, as v0.13's Duet profile drew it.
      className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 self-start rounded-full bg-(--details-chip-fill,var(--duet-card)) px-2.5 text-meta text-foreground outline-none enabled:hover:bg-(--details-chip-hover,var(--duet-card-hover)) focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
      aria-label={gt`Model`}
      data-details-model-chip=""
      disabled={disabled}
      onClick={() => setOpen(true)}
    >
      {selected ? (
        <ProviderInstanceIcon
          driverKind={selected.driverKind}
          displayName={selected.displayName}
          size="compact"
        />
      ) : null}
      <span className="truncate">{model?.name ?? formatModelSlugName(selection.model)}</span>
      {effort ? <span className="shrink-0 text-muted-foreground">{effort}</span> : null}
    </button>
  );
  if (disabled)
    return (
      <SharedTooltipTrigger
        render={<span className="flex min-w-0" />}
        label={gt`Change the model from the current conversation with operating access.`}
      >
        {pill}
      </SharedTooltipTrigger>
    );
  const models = open
    ? new Map(
        configured.map((entry) => [
          entry.instanceId,
          getAppModelOptionsForInstance(
            settings,
            entry,
            selection.instanceId === entry.instanceId ? selection.model : null,
          ),
        ]),
      )
    : new Map();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={pill} />
      {open ? (
        <PopoverPopup initialFocus={searchInputRef} align="start" padding="none">
          <ModelPickerContent
            environmentId={threadRef.environmentId}
            workspaceCwd={thread?.worktreePath ?? project?.workspaceRoot ?? null}
            activeInstanceId={selection.instanceId}
            model={selection.model}
            lockedProvider={null}
            instanceEntries={configured}
            modelOptionsByInstance={models}
            terminalOpen={false}
            searchInputRef={searchInputRef}
            onRequestClose={() => setOpen(false)}
            onInstanceModelChange={(instanceId, nextModel) => {
              useComposerDraftStore.getState().setModelSelection(
                threadRef,
                {
                  instanceId,
                  model: nextModel,
                  ...(instanceId === selection.instanceId &&
                  nextModel === selection.model &&
                  selection.options
                    ? { options: selection.options }
                    : {}),
                },
                { explicit: true, replaceOptions: true },
              );
              void apply(threadRef);
              setOpen(false);
            }}
          />
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}
