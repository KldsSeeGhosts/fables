import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  captainEmblemOf,
  DUET_EMBLEM_ORDER,
  duetAvatar,
} from "@t3tools/client-runtime/state/captain-palette";
import {
  captainTaskGroups,
  type CaptainTaskRow,
} from "@t3tools/client-runtime/state/captain-tasks";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type CaptainDocumentName,
  type Captain,
  type CaptainMemory,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { soloStatusNamedBySection, type SoloSection } from "@t3tools/client-runtime/soloRowMeta";
import { T, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { Button } from "../../components/ui/Button";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { ProviderIcon } from "../../components/ProviderIcon";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironments } from "../../state/environments";
import {
  useEnvironmentServerConfig,
  useProject,
  useProjects,
  useQuietThreadShell,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { fileRoutePathSegments, resolveFileLinkPath } from "../files/filePath";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { openSettings } from "../settings/settings-navigation";
import { DuetSoloStatus } from "../threads/SubagentRow";
import { SoloMoon } from "./SoloMoon";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import {
  useCaptainDelegations,
  useCaptainFamilies,
  useOpenThreadFromSheet,
} from "./captainSheetSupport";
import { useCaptainAvatarLabels } from "./captainAvatarLabels";
import { DuetBriefAutomations } from "./DuetBriefAutomations";
import { useLeaveDuetDetails } from "./duet-details-navigation";
import { DuetDetailsSolos } from "./DuetDetailsSolos";
import { duetProfileModel } from "./duetProfileModel";
import { captainTaskSections } from "./captainTaskList";
import { DuetConversationFileCard } from "./DuetConversationFileCard";
import { extractDuetConversationFiles } from "./duetConversationFiles";
import { DuetCreature } from "./DuetCreature";
import { DuetEmblemMotion } from "./DuetEmblemMotion";
import { LayeredDuetEmblem } from "./LayeredDuetEmblem";
import { NightSkyViewportItem } from "./NightSkyScrollView";
import { useDuetProfileStatus } from "./DuetProfileChrome";
import { useCaptainArchivedShells } from "./useDuetSolos";
import { CaptainScratchLineageSection } from "./CaptainScratchLineageSection";
import { useCaptainScratchLineage } from "./useCaptainScratchLineage";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";
import {
  useCaptainAssignments,
  useCaptainsDirectory,
  useCaptainEnvironments,
} from "./useCaptainsDirectory";
import { useChorusSky } from "./useChorusSky";
import { useDuetDetailsSky, useDuetTokens } from "./useDuetTokens";
import { DuetContextRow } from "./DuetContextRow";
import { DuetMachineLoad } from "./DuetMachineLoad";
import { DuetProfileAgentWork } from "./DuetProfileAgentWork";
import { ProfileCard, ProfileRow, Section } from "./DuetProfileRows";
import { soloRowModelName, SoloRowTime, SoloSpeedBolt } from "./SoloRowMeta";

export function ProfileSoloRows(props: {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<CaptainTaskRow>;
  /** The heading the rows sit under, if any. */
  readonly section: SoloSection | null;
  readonly hostAvailable: boolean;
  readonly closeSheet?: (() => void) | undefined;
}) {
  const tokens = useDuetTokens();
  const { rows, environmentId } = props;
  const resolveTarget = useAssignmentThreadTargets(
    environmentId,
    rows.map((row) => row.target),
  );
  const openThread = useOpenThreadFromSheet(props.closeSheet);
  const openLinkedRead = useOpenLinkedThreadRead();
  const openDuetSolo = useOpenDuetSolo();
  const leaveInspector = useLeaveDuetDetails();
  return rows.map((row) => {
    const target = resolveTarget(row.target);
    const model = row.thread?.modelSelection ?? row.subagent?.modelSelection;
    return (
      <NightSkyViewportItem key={row.key} estimatedHeight={52}>
        {(active) => (
          <ProfileRow
            label={row.title}
            leading={
              <SoloMoon
                active={active}
                driver={row.subagent?.driver ?? model?.instanceId}
                state={soloMoonState(props.hostAvailable ? row.status : "offline")}
                size={22}
                disc
              />
            }
            status={
              <>
                <DuetSoloStatus
                  status={row.status}
                  variant="text"
                  label={
                    row.status === "working" || soloStatusNamedBySection(row.status, props.section)
                      ? soloRowModelName(row)
                      : undefined
                  }
                />
                <SoloSpeedBolt row={row} tint={tokens.cardMuted} />
              </>
            }
            subtitle={row.detail ?? undefined}
            time={<SoloRowTime row={row} />}
            disabled={!props.hostAvailable && target === null}
            onPress={
              target === null
                ? undefined
                : () => {
                    if (openDuetSolo(target, row.title)) return;
                    if (target.linked) {
                      const linked = target.linked;
                      const open = () => openLinkedRead(target, linked, row.title);
                      if (leaveInspector) leaveInspector(open);
                      else open();
                    } else openThread(target.environmentId, target.threadId);
                  }
            }
          />
        )}
      </NightSkyViewportItem>
    );
  });
}

function DuetLineageConversation(props: {
  readonly captain: Captain;
  readonly environmentId: EnvironmentId;
  readonly threadId: Captain["primaryThreadId"];
  readonly fallbackTitle: string;
  readonly current?: boolean;
  readonly state?: ReturnType<typeof useDuetProfileStatus>["state"];
  readonly closeSheet: () => void;
}) {
  const gt = useGT();
  const { captain, environmentId, threadId } = props;
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const open = useOpenThreadFromSheet(props.closeSheet);
  const [glance, setGlance] = useState(0);
  return (
    <ProfileRow
      current={props.current}
      leading={
        <NightSkyViewportItem>
          {(active) => (
            <DuetEmblemMotion
              active={active && props.current === true}
              state={props.state ?? "idle"}
              size={34}
              archived={captain.archivedAt !== null}
              glanceOnEnter
              glance={glance}
              manageOpacity
            >
              <DuetCreature
                captain={captain}
                size={34}
                state={props.state ?? "idle"}
                archived={captain.archivedAt !== null}
                opacityManaged
              />
            </DuetEmblemMotion>
          )}
        </NightSkyViewportItem>
      }
      label={shell?.title ?? props.fallbackTitle}
      subtitle={props.current ? gt`Current conversation` : undefined}
      timestamp={shell?.updatedAt}
      onPressIn={() => setGlance((count) => count + 1)}
      onPress={() => open(environmentId, threadId)}
    />
  );
}

export function DuetProfileLineage(props: {
  readonly captain: Captain;
  readonly environmentId: EnvironmentId;
  readonly hostAvailable: boolean;
  readonly machine: string | undefined;
  readonly closeSheet: () => void;
  readonly conversationThreadId?: ThreadId | undefined;
}) {
  const gt = useGT();
  const { captain, environmentId } = props;
  const status = useDuetProfileStatus(environmentId, captain);
  const directory = useCaptainsDirectory({ environmentId });
  const groups = [{ environmentId, captains: [captain] }];
  useCaptainFamilies(groups);
  const assignments = useCaptainAssignments();
  const conversationThreadId = props.conversationThreadId ?? captain.primaryThreadId;
  const subagents = useCaptainDelegations(environmentId, conversationThreadId);
  const archivedShells = useCaptainArchivedShells(props.hostAvailable ? environmentId : null);
  const tasks = captainTaskGroups({
    environments: groups,
    shells: [...archivedShells, ...directory.shells],
    includeArchived: true,
    range: "all",
    nowMs: 0,
    assignments,
    lineage: { environmentId, threadId: conversationThreadId, subagents },
  }).flatMap(({ rows }) => rows);
  const finished =
    captainTaskSections(tasks).find((section) => section.kind === "finished")?.rows ?? [];
  const scratch = useCaptainScratchLineage(environmentId, captain.primaryThreadId);
  return (
    <>
      <Section title={gt`Conversations`}>
        <DuetLineageConversation
          {...props}
          threadId={captain.primaryThreadId}
          fallbackTitle={captain.name}
          state={status.state}
          current
        />
        {[...captain.earlierThreadIds].reverse().map((threadId, index) => (
          <DuetLineageConversation
            {...props}
            key={threadId}
            threadId={threadId}
            fallbackTitle={gt`Earlier conversation ${{ number: captain.earlierThreadIds.length - index }}`}
          />
        ))}
      </Section>
      <CaptainScratchLineageSection
        environmentId={environmentId}
        conversationThreadId={captain.primaryThreadId}
        rows={scratch}
        isDuet
        closeSheet={props.closeSheet}
      />
      {finished.length ? (
        <Section title={gt`Finished Solos`}>
          <ProfileSoloRows
            environmentId={environmentId}
            rows={finished}
            section="finished"
            hostAvailable={props.hostAvailable}
            closeSheet={props.closeSheet}
          />
        </Section>
      ) : null}
    </>
  );
}

function ProfileFleet() {
  const gt = useGT();
  const navigation = useNavigation();
  const directory = useCaptainEnvironments();
  const { presentationById } = useEnvironments();
  const openThread = useOpenThreadFromSheet();
  const fleet = directory.flatMap((entry) =>
    entry.captains
      .filter((captain) => captain.kind === "duet" && captain.archivedAt === null)
      .map((captain) => ({ captain, machine: entry.label, environmentId: entry.environmentId })),
  );
  const machines = [...new Set(fleet.map((row) => row.environmentId))];
  const online = (id: EnvironmentId) => presentationById.get(id)?.connection.phase === "connected";
  return (
    <Section title={gt`Fleet`}>
      <ProfileCard>
        {fleet.map(({ captain, machine, environmentId }, index) => (
          <ProfileRow
            key={scopedThreadKey(environmentId, captain.primaryThreadId)}
            label={captain.name}
            subtitle={machine}
            leading={
              <DuetCreature
                captain={captain}
                size={22}
                state={online(environmentId) ? "idle" : "offline"}
              />
            }
            detail={online(environmentId) ? gt`Online` : gt`Offline`}
            separated={index > 0}
            onPress={() => openThread(environmentId, captain.primaryThreadId)}
          />
        ))}
        <ProfileRow
          icon="desktopcomputer"
          label={gt`${{ online: machines.filter(online).length }} of ${{ total: machines.length }} machines online`}
          separated={fleet.length > 0}
          onPress={() => openSettings(navigation, "SettingsEnvironments")}
        />
      </ProfileCard>
    </Section>
  );
}

/** Profile pills draw 36pt tall; this slop brings their touch target to 44pt. */
const PROFILE_PILL_HIT_SLOP = { top: 4, bottom: 4 } as const;

/** What the profile's Library rows open: one Duet document, its memories or its shared files. */
export type DuetLibraryFocus = CaptainDocumentName | "memories" | "files";

export function DuetBriefBody(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly machine: string | undefined;
  readonly hostAvailable: boolean;
  readonly agentWorkThread: ScopedThreadRef | null;
  readonly editable: boolean;
  readonly menu: AppBarMenu | null;
  /** Whether the Duet has a CREW.md, so the Library lists it. */
  readonly hasCrew: boolean;
  readonly onOpenLibrary: (focus: DuetLibraryFocus) => void;
  readonly onEdit: () => void;
  readonly onOpenLineage: () => void;
  readonly closeSheet: () => void;
  readonly solosFirst?: boolean | undefined;
  readonly providerAgents?: ReactNode;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const sky = useChorusSky();
  const navigation = useNavigation();
  const { environmentId, captain, hostAvailable } = props;
  const detailsSky = useDuetDetailsSky();
  const status = useDuetProfileStatus(environmentId, captain);
  const role = captain.role.trim() || (captain.kind === "chorus" ? gt`Fleet coordinator` : "");
  const leaveInspector = useLeaveDuetDetails();
  const solos = (
    <DuetDetailsSolos
      environmentId={environmentId}
      captain={captain}
      hostAvailable={hostAvailable}
      threadId={props.agentWorkThread?.threadId}
      onOpenHistory={props.onOpenLineage}
    />
  );
  return (
    <>
      {props.solosFirst ? solos : null}
      <View className="flex-row items-center gap-3 pb-4 pt-1">
        <View className="relative">
          <NightSkyViewportItem>
            {(active) => (
              <LayeredDuetEmblem
                captain={captain}
                state={status.state}
                size={52}
                active={active}
                archived={captain.archivedAt !== null}
                appear
                idleRepeat
              />
            )}
          </NightSkyViewportItem>
          {captain.kind === "chorus" ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              className="absolute inset-0 rounded-full"
              style={{ borderWidth: 1, borderColor: sky.ring }}
            />
          ) : null}
          {status.badge ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute -bottom-0.5 -right-0.5 size-[22px] items-center justify-center rounded-full border-[3px]"
              style={{ backgroundColor: status.dot, borderColor: detailsSky.band }}
            >
              <SymbolView name={status.badge} size={10} tintColor={tokens.badgeForeground} />
            </View>
          ) : null}
        </View>
        <View className="min-w-0 flex-1">
          <Text accessibilityRole="header" numberOfLines={1} className="font-t3-semibold text-xl">
            {captain.name}
          </Text>
          <View className="flex-row items-center gap-1.5">
            <View
              className="size-[6px] shrink-0 rounded-full"
              style={{ backgroundColor: status.dot }}
            />
            <Text numberOfLines={1} className="shrink text-sm" style={{ color: status.color }}>
              {status.label}
            </Text>
            {props.machine && captain.kind !== "chorus" ? (
              <Text
                numberOfLines={1}
                className="shrink text-sm"
                style={{ color: tokens.cardMuted }}
              >
                {gt`· ${{ machine: props.machine }}`}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
      <DuetContextRow
        environmentId={environmentId}
        captain={captain}
        hostAvailable={hostAvailable}
      />
      <View className="flex-row flex-wrap items-center gap-2 pt-2.5">
        <ProfileModelPill
          environmentId={environmentId}
          captain={captain}
          hostAvailable={hostAvailable}
        />
        {role === "" ? null : props.editable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={gt`Edit profile`}
            onPress={props.onEdit}
            hitSlop={PROFILE_PILL_HIT_SLOP}
            className="min-h-[36px] min-w-0 shrink justify-center"
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
          >
            <Text numberOfLines={1} className="text-sm" style={{ color: tokens.cardMuted }}>
              {role}
            </Text>
          </Pressable>
        ) : (
          <Text
            numberOfLines={1}
            className="min-w-0 shrink text-sm"
            style={{ color: tokens.cardMuted }}
          >
            {role}
          </Text>
        )}
      </View>
      {props.agentWorkThread ? <DuetProfileAgentWork threadRef={props.agentWorkThread} /> : null}
      {props.solosFirst ? null : solos}
      {props.providerAgents}
      {captain.kind === "chorus" ? <ProfileFleet /> : null}
      <Section title={gt({ context: "Duet profile section of scheduled tasks" })`Scheduled`}>
        <ProfileCard>
          <View className="px-3 py-1.5">
            <DuetBriefAutomations
              environmentId={environmentId}
              captain={captain}
              hostAvailable={hostAvailable}
            />
          </View>
        </ProfileCard>
      </Section>
      <DuetLibraryLinks hasCrew={props.hasCrew} onOpen={props.onOpenLibrary} />
      <DuetProfileComputer
        environmentId={environmentId}
        captain={captain}
        machine={props.machine}
        hostAvailable={hostAvailable}
        menu={props.menu}
        closeSheet={props.closeSheet}
      />
      <DuetMachineLoad environmentId={environmentId} hostAvailable={hostAvailable} />
      <View className="mt-5">
        <ProfileCard>
          <ProfileRow
            icon="bell.badge"
            label={gt`Notifications`}
            onPress={() => {
              const open = () => openSettings(navigation, "SettingsNotifications");
              if (leaveInspector) leaveInspector(open);
              else open();
            }}
          />
        </ProfileCard>
      </View>
    </>
  );
}

/** The Duet's documents, each opening on its own page, as desktop's Library lists them. */
function DuetLibraryLinks(props: {
  readonly hasCrew: boolean;
  readonly onOpen: (focus: DuetLibraryFocus) => void;
}) {
  const gt = useGT();
  const rows: ReadonlyArray<{
    readonly focus: DuetLibraryFocus;
    readonly icon: AppSymbolName;
    readonly label: string;
  }> = [
    { focus: "AGENTS.md", icon: "doc.text", label: gt({ context: "Duet document" })`Instructions` },
    {
      focus: "NOTES.md",
      icon: "square.and.pencil",
      label: gt({ context: "Duet document" })`Notes`,
    },
    { focus: "memories", icon: "brain", label: gt({ context: "Duet document" })`Memories` },
    {
      focus: "DIGEST.md",
      icon: { ios: "book", android: "chat" },
      label: gt({ context: "Duet document" })`Digest`,
    },
    ...(props.hasCrew
      ? [
          {
            focus: "CREW.md",
            icon: "person.2",
            label: gt({ context: "Duet document" })`Crew`,
          } as const,
        ]
      : []),
    { focus: "files", icon: "folder", label: gt`Files` },
  ];
  return (
    <Section title={gt({ context: "Duet documents" })`Library`}>
      <ProfileCard>
        {rows.map((row, index) => (
          <ProfileRow
            key={row.focus}
            icon={row.icon}
            label={row.label}
            // A document row names its file, as desktop's does.
            detail={row.focus.endsWith(".md") ? row.focus : undefined}
            separated={index > 0}
            onPress={() => props.onOpen(row.focus)}
          />
        ))}
      </ProfileCard>
    </Section>
  );
}

function ProfileModelPill(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly hostAvailable: boolean;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const { environmentId, captain } = props;
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, captain.primaryThreadId));
  const config = useEnvironmentServerConfig(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const resolved = shell?.modelSelection
    ? duetProfileModel(shell.modelSelection, config?.providers)
    : null;
  const model = resolved?.selection;
  const provider = resolved?.provider;
  const modelLabel = resolved?.label ?? gt`Unavailable`;
  const effort = resolved?.effort ?? null;
  const disabled = !props.hostAvailable || !canOperate || model === undefined;
  const chip = useDuetDetailsSky().chip;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Model: ${{ model: [modelLabel, effort].filter(Boolean).join(", ") }}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={PROFILE_PILL_HIT_SLOP}
      onPress={() =>
        navigation.dispatch(
          StackActions.push("ThreadSettingsSheet", {
            environmentId,
            threadId: captain.primaryThreadId,
            draftKey: scopedThreadKey(environmentId, captain.primaryThreadId),
          }),
        )
      }
      className="min-h-[36px] max-w-full flex-row items-center gap-1.5 rounded-full px-3"
      style={({ pressed }) => ({
        backgroundColor: pressed ? tokens.cardHover : chip,
        opacity: disabled ? 0.6 : 1,
      })}
    >
      {model ? (
        <ProviderIcon
          provider={provider?.driver ?? model.instanceId}
          iconUrl={provider?.iconUrl}
          size={14}
        />
      ) : null}
      <Text numberOfLines={1} className="shrink font-t3-medium text-sm">
        {modelLabel}
      </Text>
      {effort ? (
        <Text numberOfLines={1} className="text-sm" style={{ color: tokens.cardMuted }}>
          {effort}
        </Text>
      ) : null}
      {disabled ? null : <SymbolView name="chevron.down" size={11} tintColor={tokens.icon} />}
    </Pressable>
  );
}

export function DuetNewConversationButton(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly hostAvailable: boolean;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { environmentId, captain, hostAvailable } = props;
  const canReset = useAtomValue(
    serverEnvironment.resetCaptainConversation.permissionAtom(environmentId),
  );
  const reset = useAtomCommand(serverEnvironment.resetCaptainConversation, {
    reportFailure: false,
  });
  const openThread = useOpenThreadFromSheet();
  const startNewConversation = () =>
    Dialog.confirm({
      title: gt`Start a new conversation?`,
      message: gt`A new conversation will keep this Duet’s documents, memories and scheduled tasks. You can still open the earlier conversation.`,
      confirmText: gt`New conversation`,
      onConfirm: () => {
        void reset({
          environmentId,
          input: { captainId: captain.id, expectedThreadId: captain.primaryThreadId },
        }).then((result) => {
          if (result._tag === "Success") openThread(environmentId, result.value.primaryThreadId);
          else
            Dialog.alert(
              gt`Could not reset conversation.`,
              String(squashAtomCommandFailure(result)),
            );
        });
      },
    });
  if (!canReset || !hostAvailable || captain.archivedAt !== null) return null;
  return (
    <View className="items-center px-4 pb-1 pt-2" style={{ backgroundColor: tokens.background }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`New conversation`}
        onPress={startNewConversation}
        className="min-h-[44px] flex-row items-center gap-2 rounded-full px-4"
        style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
      >
        <SymbolView name="plus.bubble" size={20} tintColor={tokens.cardMuted} />
        <Text className="font-t3-semibold text-sm">{gt`New conversation`}</Text>
      </Pressable>
    </View>
  );
}

export function DuetProfileLibrary(props: {
  readonly name: string;
  readonly captain: Captain;
  readonly document: DuetLibraryFocus | undefined;
  readonly environmentId: EnvironmentId;
  readonly instructions: ReactNode | null;
  readonly digest: ReactNode | null;
  readonly crew: ReactNode | null;
  readonly notes: ReactNode | null;
  readonly memories: ReadonlyArray<CaptainMemory>;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const navigation = useNavigation();
  const { captain, environmentId } = props;
  const ref = scopeThreadRef(environmentId, captain.primaryThreadId);
  const turnItems = useAtomValue(
    environmentThreadDetails.threadAtom(ref),
    (thread) => thread?.projection.visibleTurnItems,
  );
  const shell = useQuietThreadShell(ref);
  const project = useProject(shell ? scopeProjectRef(environmentId, shell.projectId) : null);
  const openThread = useOpenThreadFromSheet();
  const leaveInspector = useLeaveDuetDetails();
  const files = [];
  const links = new Set<string>();
  if ((props.document === undefined || props.document === "files") && turnItems !== undefined) {
    for (let index = turnItems.length - 1; index >= 0 && files.length < 20; index--) {
      const item = turnItems[index]?.item;
      if (item?.type !== "assistant_message" || item.streaming) continue;
      for (const file of extractDuetConversationFiles(item.text).files) {
        if (file.document !== null || links.has(file.href) || files.length >= 20) continue;
        const link = resolveMarkdownLinkPresentation(file.href);
        if (link.kind !== "file") continue;
        const path = resolveFileLinkPath(shell?.worktreePath ?? project?.workspaceRoot, link.path);
        if (path === null) continue;
        links.add(file.href);
        files.push({ ...file, path, line: link.line });
      }
    }
  }
  const empty = (text: string) => (
    <Text style={{ color: tokens.cardMuted, fontSize: 14 }}>{text}</Text>
  );
  const show = (name: DuetLibraryFocus) => props.document === undefined || props.document === name;
  return (
    <>
      {show("AGENTS.md") ? (
        <Section title={gt({ context: "Duet document" })`Instructions`}>
          {props.instructions ?? empty(gt`No instructions yet.`)}
        </Section>
      ) : null}
      {show("NOTES.md") ? (
        <Section title={gt({ context: "Duet document" })`Notes`}>
          {props.notes ?? empty(gt`No notes yet.`)}
        </Section>
      ) : null}
      {show("memories") ? (
        <Section title={gt({ context: "Duet document" })`Memories`}>
          {props.memories.length === 0
            ? empty(gt`No essential memories yet.`)
            : props.memories.map((memory) => (
                <Text key={memory.id} className="py-1 text-sm">
                  {memory.text}
                </Text>
              ))}
        </Section>
      ) : null}
      {show("CREW.md") && props.crew ? (
        <Section title={gt({ context: "Duet document" })`Crew`}>{props.crew}</Section>
      ) : null}
      {show("DIGEST.md") ? (
        <Section title={gt({ context: "Duet document" })`Digest`}>
          {props.digest ?? empty(gt`Nothing new yet.`)}
        </Section>
      ) : null}
      {show("files") ? (
        <>
          <Section title={gt`Files`} detail={gt`From this conversation`}>
            {files.length === 0
              ? empty(gt`Files ${{ name: props.name }} shares appear here.`)
              : files.map((file) => (
                  <DuetConversationFileCard
                    key={file.href}
                    name={file.name}
                    detail={gt`Document · ${{ extension: file.extension.toUpperCase() }}`}
                    onOpen={() => {
                      const open = () =>
                        navigation.navigate("ThreadFile", {
                          environmentId: String(environmentId),
                          threadId: String(captain.primaryThreadId),
                          path: fileRoutePathSegments(file.path),
                          ...(file.line === undefined ? {} : { line: String(file.line) }),
                        });
                      if (leaveInspector) leaveInspector(open);
                      else open();
                    }}
                  />
                ))}
          </Section>
          {props.document !== undefined || captain.earlierThreadIds.length === 0 ? null : (
            <Section title={gt`Conversations`}>
              <ProfileCard>
                {[...captain.earlierThreadIds].reverse().map((threadId, index) => (
                  <ProfileRow
                    key={threadId}
                    label={gt`Earlier conversation ${{ number: captain.earlierThreadIds.length - index }}`}
                    onPress={() => openThread(environmentId, threadId)}
                    separated={index > 0}
                  />
                ))}
              </ProfileCard>
            </Section>
          )}
        </>
      ) : null}
    </>
  );
}

export function DuetProfileComputer(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly machine: string | undefined;
  readonly hostAvailable: boolean;
  readonly menu: AppBarMenu | null;
  readonly closeSheet: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const shell = useQuietThreadShell(
    scopeThreadRef(props.environmentId, props.captain.primaryThreadId),
  );
  const leaveInspector = useLeaveDuetDetails();
  const items = props.menu?.items.filter((item) => item.id !== "run-on") ?? [];
  const renderAction = (item: AppBarMenuItem) => {
    if ("items" in item) return <View key={item.id}>{item.items.map(renderAction)}</View>;
    return (
      <ProfileRow
        key={item.id}
        label={item.title}
        subtitle={item.subtitle}
        disabled={!props.hostAvailable || item.disabled}
        separated
        onPress={() => {
          if (leaveInspector) leaveInspector(item.onPress);
          else {
            props.closeSheet();
            item.onPress();
          }
        }}
      />
    );
  };
  return (
    <>
      {/* Chorus lists every machine in its Fleet section. */}
      {props.captain.kind === "chorus" ? null : (
        <Section title={gt`Machine`}>
          <ProfileCard>
            <ProfileRow
              icon="desktopcomputer"
              label={props.machine ?? gt`Machine`}
              detail={props.hostAvailable ? gt`Online` : gt`Offline`}
              onPress={() => {
                const open = () => openSettings(navigation, "SettingsEnvironments");
                if (leaveInspector) leaveInspector(open);
                else open();
              }}
            />
          </ProfileCard>
        </Section>
      )}
      {shell?.branch || items.length > 0 ? (
        <Section title={gt`Workspace`}>
          <ProfileCard>
            {shell?.branch ? (
              <ProfileRow
                icon="arrow.triangle.branch"
                label={gt({ context: "field label" })`Branch`}
                detail={shell.branch}
              />
            ) : null}
            {items.map(renderAction)}
          </ProfileCard>
        </Section>
      ) : null}
      {props.captain.kind === "chorus" ? (
        <Section title={gt`Linked machines`}>
          <Text className="text-sm text-foreground-muted">
            <T>
              Chorus recaps can be incomplete when a linked machine is offline or running an older
              version.
            </T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            <T>
              Routing to a Duet on another machine requires a full-access link. A confirmed route
              can show an unknown status while that machine is offline. Routed results appear the
              next time you message Chorus.
            </T>
          </Text>
        </Section>
      ) : null}
    </>
  );
}

export function DuetProfileEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly captain: Captain;
  readonly editable: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { captain, environmentId } = props;
  const tokens = useDuetTokens();
  const labels = useCaptainAvatarLabels();
  const config = useEnvironmentServerConfig(environmentId);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.archivedAt === null &&
      !isScratchProject(project, config?.scratchWorkspaceRoot),
  );
  const [emblem, setEmblem] = useState(() => captainEmblemOf(captain.avatar));
  const [projectIds, setProjectIds] = useState<ReadonlyArray<ProjectId>>(captain.scopedProjectIds);
  const previewAvatar =
    emblem === captainEmblemOf(captain.avatar) ? captain.avatar : duetAvatar(emblem);
  const [name, setName] = useState(captain.name);
  const [role, setRole] = useState(captain.role);
  const [instructions, setInstructions] = useState(captain.instructions);
  const [inlineEditsEnabled, setInlineEditsEnabled] = useState(captain.inlineEditsEnabled ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useAtomCommand(serverEnvironment.updateCaptain, { reportFailure: false });
  const submit = async () => {
    if (saving || !props.editable || name.trim() === "") return;
    setSaving(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        captainId: captain.id,
        ...(name.trim() !== captain.name ? { name: name.trim() } : {}),
        ...(role.trim() !== captain.role ? { role: role.trim() } : {}),
        ...(instructions !== captain.instructions ? { instructions } : {}),
        ...(captain.kind === "duet" && inlineEditsEnabled !== (captain.inlineEditsEnabled ?? false)
          ? { inlineEditsEnabled }
          : {}),
        ...(emblem !== captainEmblemOf(captain.avatar) ? { avatar: previewAvatar } : {}),
        ...(projectIds === captain.scopedProjectIds ? {} : { scopedProjectIds: projectIds }),
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
    } else {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt`Could not save Duet.`);
    }
  };
  const editable = props.editable && !saving;
  return (
    <View className="gap-4 pb-4 pt-2">
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm">{gt`Name`}</Text>
        <TextInput
          accessibilityLabel={gt`Name`}
          value={name}
          onChangeText={setName}
          maxLength={80}
          editable={editable}
        />
      </View>
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm">{gt`Role`}</Text>
        <TextInput
          accessibilityLabel={gt`Role`}
          value={role}
          onChangeText={setRole}
          maxLength={120}
          editable={editable}
        />
      </View>
      <View className="gap-1.5">
        <Text className="font-t3-medium text-sm">
          {gt({ context: "Duet document" })`Instructions`}
        </Text>
        <TextInput
          accessibilityLabel={gt({ context: "Duet document" })`Instructions`}
          multiline
          value={instructions}
          onChangeText={setInstructions}
          maxLength={16000}
          editable={editable}
          className="min-h-28"
          textAlignVertical="top"
        />
      </View>
      {captain.kind === "duet" ? (
        <View className="gap-2">
          {captain.coordinatorOnly ? (
            <ListToggleRow
              label={gt`Allow small edits`}
              description={gt`Lets this coordinating Duet handle small edits in its own verified worktree.`}
              value={inlineEditsEnabled}
              onValueChange={setInlineEditsEnabled}
              disabled={!editable}
            />
          ) : null}
          <NightSkyViewportItem>
            {(active) => (
              <LayeredDuetEmblem
                captain={{ ...captain, avatar: previewAvatar }}
                size={72}
                active={active}
                appear
                idleRepeat
              />
            )}
          </NightSkyViewportItem>
          <Text className="font-t3-medium text-sm">{gt`Emblem`}</Text>
          <View className="flex-row flex-wrap gap-2">
            {DUET_EMBLEM_ORDER.map((entry) => (
              <Pressable
                key={entry}
                accessibilityRole="radio"
                accessibilityLabel={labels.emblems[entry]}
                accessibilityState={{ checked: entry === emblem, disabled: !editable }}
                disabled={!editable}
                onPress={() => setEmblem(entry)}
                className="size-11 items-center justify-center rounded-xl"
                style={{ backgroundColor: entry === emblem ? tokens.cardActive : tokens.card }}
              >
                <DuetCreature captain={{ ...captain, avatar: duetAvatar(entry) }} size={30} />
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
      {projects.length > 0 ? (
        <View className="gap-2">
          <Text className="font-t3-medium text-sm">{gt`Projects`}</Text>
          <ProfileCard>
            {projects.map((project, index) => {
              const selected = projectIds.includes(project.id);
              return (
                <Pressable
                  key={project.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selected, disabled: !editable }}
                  disabled={!editable}
                  onPress={() =>
                    setProjectIds((ids) =>
                      selected ? ids.filter((id) => id !== project.id) : [...ids, project.id],
                    )
                  }
                  className="min-h-11 flex-row items-center gap-2 px-3 py-2"
                  style={
                    index > 0 ? { borderTopWidth: 1, borderColor: tokens.hairline } : undefined
                  }
                >
                  <Text className="flex-1 text-sm">{project.title}</Text>
                  {selected ? (
                    <SymbolView name="checkmark" size={15} tintColor={tokens.foreground} />
                  ) : null}
                </Pressable>
              );
            })}
          </ProfileCard>
          {projectIds.length === 0 ? (
            <Text className="text-xs text-foreground-muted">{gt`All projects`}</Text>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        label={gt`Save`}
        tone="primary"
        disabled={!editable || !name.trim()}
        onPress={() => void submit()}
      />
    </View>
  );
}
