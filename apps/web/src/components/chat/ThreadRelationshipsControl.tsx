import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { runInNewLayoutTab } from "../../layout/layoutStore";
import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  captainLocalTaskStatus,
  captainTaskActivityMs,
  captainTaskFinishedMs,
  isActiveDuetSoloStatus,
  captainWorkingVisibleCount,
  duetFinishedExpansionKey,
  foldCaptainFinishedTasks,
  normalizeExpandedDuetKeys,
  toggleExpandedDuetKey,
  type CaptainTaskRow,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  captainScratchStatusLabel,
  type CaptainScratchLineageRow,
} from "@t3tools/client-runtime/state/captain-scratch-lineage";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  deriveProviderSubagentStatus,
  formatSubagentEffort,
  readSelectedEffortValue,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isParentThreadRelationship,
  threadRelationshipRowStatus,
  orderWebThreadLineageRows,
  resolveMergeBackTargetThreadId,
  selectLatestSubagentsByChildThread,
  type ThreadRelationshipEdge,
  type ThreadRelationshipWalkRow,
} from "@t3tools/client-runtime/state/thread-relationships";
import {
  canDetachThreadProviderSession,
  resolveLatestMergeBackRun,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  AuthOrchestrationOperateScope,
  isProviderNativeSubagentThread,
  NodeId,
  type EnvironmentId,
  type Captain,
  type OrchestrationV2DelegatedFrom,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import {
  formatSoloWorkingTime,
  soloWorkingDeadline,
  modelSelectionSpeed,
  soloSectionFor,
  type SoloTimeInput,
} from "@t3tools/client-runtime/soloRowMeta";
import { groupBy } from "effect/Array";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  BotIcon,
  EllipsisIcon,
  CornerLeftUpIcon,
  GitForkIcon,
  HistoryIcon,
  MessageSquareDashedIcon,
  MessagesSquareIcon,
  PanelRightIcon,
  PlusIcon,
  SquareIcon,
  UnplugIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part as gtPart } from "gt-react";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { MessageResolver } from "~/i18n/messages";
import { flushSync } from "react-dom";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import {
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadShellsWhen,
  useThreadRelationshipShells,
  useReopenedRemoteTasks,
  useHiddenThreadKeys,
  useAnyEnvironmentHiding,
} from "../../state/entities";
import {
  useEnvironment,
  useEnvironmentMachines,
  useEnvironmentProviders,
} from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { serverEnvironment } from "../../state/server";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  hasInstanceBadge,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { orchestrationEnvironment, threadTitlesRead } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { AgentElapsed } from "./AgentElapsed";
import { SoloMetaParts, SoloStatusTime } from "./SoloRowMeta";
import { SoloHostIcon, useSoloHost } from "./SoloHostIcon";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { ThreadLineageWorkflowRow } from "./ThreadLineageWorkflowRow";
import {
  reconcileProjectedSubagent,
  resolvePanelSubagentStopTarget,
} from "./threadSubagentsPanel.logic";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useNowAfter } from "../../hooks/useDeadline";
import { useNowMinute } from "../../hooks/useNowMinute";
import { openSoloHistory } from "./threadDetailsTab";
import { useCaptain } from "../captains/useCaptain";
import { useCaptainScratchLineage } from "../captains/useCaptainScratchLineage";
import { useDuetThreadTrigger, useDuetThreadTriggers } from "../captains/useDuetThreadTrigger";
import { useDuetSolos } from "../captains/useDuetSolos";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { textDirection } from "~/textDirection";
import { duetSoloTokens } from "./duetDetailsSolo.logic";
import { ThreadDetailsStopButton } from "./ThreadDetailsStopButton";
import { useSubagentStop } from "./useSubagentStop";
import { formatRelativeElapsed } from "../../timestampFormat";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { openSideThread, resolveThreadOpenRoute } from "../../lib/sideChatPane";
import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "../../rightPanelStore";

import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SoloMoon } from "./SoloMoon";
import { soloStatusLabel, soloStatusTextClass } from "./DuetSoloRow";
import { soloMoonState } from "@t3tools/client-runtime/state/night-sky";
import {
  THREAD_DETAILS_PANEL_ACTION_GROUP_CLASS,
  THREAD_DETAILS_PANEL_META_CLASS,
} from "./threadDetailsPanelStyles";

const DUET_RECENTLY_FINISHED_LIMIT = 3;
const DUET_RECENTLY_FINISHED_WINDOW_MS = 24 * 60 * 60_000;
const DUET_FINISHED_EXPANDED_KEY = "t3code:duet-lineage-finished-expanded";

// Page inline relationships and previous agents so long histories stay bounded inside the card.
const THREAD_LINEAGE_INITIAL_COUNT = 6;
const THREAD_LINEAGE_PAGE_COUNT = 12;
// Two lines fill the 40px row; the multiline variant's padding on top would space the rows apart.
const THREAD_LINEAGE_ROW_CLASS = "h-auto min-h-10 flex-1 sm:h-auto sm:min-h-10";

function resolveThreadLineageWindow<Row>(
  rows: ReadonlyArray<Row>,
  visibleCount: number,
): { readonly visibleRows: ReadonlyArray<Row>; readonly hiddenCount: number } {
  const visibleRows = rows.slice(0, visibleCount);
  return { visibleRows, hiddenCount: rows.length - visibleRows.length };
}

function ThreadLineageRowList(props: {
  readonly id?: string;
  readonly hiddenCount: number;
  readonly onShowMore: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const listRef = useRef<HTMLUListElement>(null);
  const showMore = () => {
    const firstNewRow = listRef.current?.children.length ?? 0;
    flushSync(props.onShowMore);
    // The button can leave with the last page, so focus continues on the first revealed row.
    listRef.current?.children[firstNewRow]?.querySelector<HTMLElement>("button")?.focus();
  };
  return (
    <>
      {/* The list grows by page and the details panel scrolls it; a nested scroller would trap the wheel. */}
      <ul
        ref={listRef}
        id={props.id}
        tabIndex={-1}
        aria-label={gt`Related threads`}
        className="m-0 flex flex-col gap-0.5 list-none overflow-x-clip p-0"
      >
        {props.children}
      </ul>
      {props.hiddenCount > 0 ? (
        <ThreadDetailsControl onClick={showMore} tone="muted">
          <PlusIcon aria-hidden className="size-4 shrink-0" />
          <T>
            Show <Var>{Math.min(props.hiddenCount, THREAD_LINEAGE_PAGE_COUNT)}</Var> more
          </T>
        </ThreadDetailsControl>
      ) : null}
    </>
  );
}

type RemoteSubagent = OrchestrationV2Subagent & {
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
};

/** A task delegated to a linked environment has no thread here, so it gets its own row kind. */
type LineageRow = ThreadRelationshipWalkRow | { readonly remote: RemoteSubagent };

interface DuetSoloTaskMeta {
  readonly status: CaptainTaskStatus;
  readonly activityAtMs: number;
  readonly finishedAtMs: number | null;
  readonly needsApproval: boolean;
}

/** A finished Solo's outcome word; a failure reads in the destructive color. */
function SoloStatusWord(props: { status: CaptainTaskStatus; children: ReactNode }) {
  return (
    <span
      className={props.status === "failed" ? "shrink-0 text-destructive-foreground" : "shrink-0"}
    >
      {props.children}
    </span>
  );
}

/** "Needs you" does not say a Solo waits on an approval, so that row keeps its word. */
const duetRowSection = (meta: DuetSoloTaskMeta) =>
  meta.needsApproval ? null : soloSectionFor(meta.status);

const soloTimeInput = (meta: DuetSoloTaskMeta): SoloTimeInput => ({
  status: meta.status,
  activityAtMs: meta.activityAtMs,
  finishedAtMs: meta.finishedAtMs,
});

const lineageRowKey = (row: LineageRow) =>
  "remote" in row ? `remote:${row.remote.id}` : `thread:${row.threadId}`;

const lineageRowStatus = (row: LineageRow) =>
  "remote" in row ? row.remote.status : row.edge.status;

const isFinishedAgentStatus = (status: string | null | undefined) =>
  ["completed", "failed", "error", "cancelled", "interrupted", "idle"].includes(status ?? "");

function ThreadLineageGroup<Row extends LineageRow>(props: {
  readonly label: string | null;
  readonly rows: ReadonlyArray<Row>;
  readonly expanded?: boolean;
  readonly onExpandedChange?: ((expanded: boolean) => void) | undefined;
  readonly children: (rows: ReadonlyArray<Row>) => ReactNode;
}) {
  const gt = useGT();
  const listId = useId();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(props.expanded ?? false);
  const expanded = props.onExpandedChange ? (props.expanded ?? false) : uncontrolledExpanded;
  const [visibleCount, setVisibleCount] = useState(THREAD_LINEAGE_INITIAL_COUNT);
  const { visibleRows, hiddenCount } = resolveThreadLineageWindow(props.rows, visibleCount);
  const failedCount = props.rows.filter((row) => {
    const status = lineageRowStatus(row);
    return status === "failed" || status === "error";
  }).length;
  if (props.rows.length === 0) return null;
  const rows = (
    <ThreadLineageRowList
      id={listId}
      hiddenCount={hiddenCount}
      onShowMore={() => setVisibleCount((count) => count + THREAD_LINEAGE_PAGE_COUNT)}
    >
      {props.children(visibleRows)}
    </ThreadLineageRowList>
  );
  if (!props.label) return rows;
  return (
    <>
      <ThreadDetailsControl
        part="choice"
        chevronAlign="icon"
        className="h-8 min-h-8 sm:min-h-8 aria-expanded:[&>svg:last-child]:rotate-90"
        aria-label={props.label}
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        onClick={() => {
          if (props.onExpandedChange) props.onExpandedChange(!expanded);
          else setUncontrolledExpanded(!expanded);
        }}
      >
        <HistoryIcon />
        <MenuItemLabel className="min-w-0 flex-1">
          {gt`${plural({ count: props.rows.length }, { one: gtPart`${{ count: props.rows.length }} previous agent`, other: gtPart`${{ count: props.rows.length }} previous agents` })}`}
        </MenuItemLabel>
        {failedCount > 0 ? (
          <span className={`${THREAD_DETAILS_PANEL_META_CLASS} text-destructive-foreground`}>
            <T>
              <Var>{failedCount}</Var> failed
            </T>
          </span>
        ) : null}
      </ThreadDetailsControl>
      {expanded ? rows : null}
    </>
  );
}

/** A Duet section; Working caps its rows so a busy Duet keeps the card bounded. */
function DuetSoloSection(props: {
  readonly label: string;
  readonly rows: ReadonlyArray<LineageRow>;
  readonly capped: boolean;
  readonly renderRow: (row: LineageRow) => ReactNode;
}) {
  const [extra, setExtra] = useState(0);
  const visibleCount = props.capped
    ? captainWorkingVisibleCount(props.rows.length, THREAD_LINEAGE_INITIAL_COUNT + extra)
    : props.rows.length;
  return (
    <div className="not-first:mt-1.5">
      <div className="px-2 pb-0.5 pt-1 text-caption text-muted-foreground">{props.label}</div>
      <ThreadLineageRowList
        hiddenCount={props.rows.length - visibleCount}
        onShowMore={() => setExtra((count) => count + THREAD_LINEAGE_PAGE_COUNT)}
      >
        {props.rows.slice(0, visibleCount).map((row) => props.renderRow(row))}
      </ThreadLineageRowList>
    </div>
  );
}

function DuetFinishedSection(props: {
  readonly duetKey: string;
  readonly rows: ReadonlyArray<LineageRow>;
  readonly latestFinishedMs: number | null;
  readonly nowMs: number;
  readonly renderRow: (row: LineageRow) => ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const listId = useId();
  const [storedKeys, setStoredKeys] = useLocalStorage<unknown, unknown>(
    DUET_FINISHED_EXPANDED_KEY,
    null,
    Schema.Unknown,
  );
  const expanded = normalizeExpandedDuetKeys(storedKeys).includes(props.duetKey);
  const { visible } = foldCaptainFinishedTasks(props.rows, expanded);
  return (
    <div className="not-first:mt-1.5">
      <ThreadDetailsControl
        part="choice"
        chevronAlign="icon"
        tone="muted"
        className="h-8 min-h-8 sm:min-h-8 aria-expanded:[&>svg:last-child]:rotate-90"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        onClick={() =>
          setStoredKeys((current: unknown) => toggleExpandedDuetKey(current, props.duetKey))
        }
      >
        <span className="min-w-0 flex-1 truncate text-caption">
          {gt({ context: "finished Solo tasks" })`${{ count: props.rows.length }} finished`}
        </span>
        {props.latestFinishedMs === null ? null : (
          <span className={THREAD_DETAILS_PANEL_META_CLASS}>
            {gt({ context: "when the most recent Solo task finished" })`latest ${{
              elapsed: formatRelativeElapsed(Math.max(0, props.nowMs - props.latestFinishedMs), m)
                .label,
            }}`}
          </span>
        )}
      </ThreadDetailsControl>
      {visible.length > 0 ? (
        <ThreadLineageRowList id={listId} hiddenCount={0} onShowMore={() => {}}>
          {visible.map((row) => props.renderRow(row))}
        </ThreadLineageRowList>
      ) : null}
    </div>
  );
}

function relationshipLabel(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
  resolve: MessageResolver,
) {
  if (edge.kind === "transfer") return resolve(msg("Context transfer"));
  if (edge.kind === "subagent") {
    return edge.sourceThreadId === currentThreadId
      ? resolve(msg("Subagent"))
      : resolve(msg("Parent agent"));
  }
  return edge.sourceThreadId === currentThreadId
    ? resolve(msg({ context: "noun, a forked thread" })`Fork`)
    : resolve(msg("Parent thread"));
}

function relationshipHint(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
  sideChat: boolean,
  resolve: MessageResolver,
) {
  if (sideChat) return resolve(msg("Open side chat"));
  if (edge.kind === "transfer") return resolve(msg("Open context transfer in this chat"));
  if (edge.kind === "subagent") {
    return edge.sourceThreadId === currentThreadId
      ? resolve(msg("Open subagent"))
      : resolve(msg("Open parent agent in this chat"));
  }
  return edge.sourceThreadId === currentThreadId
    ? resolve(msg("Open fork in this chat"))
    : resolve(msg("Open parent thread in this chat"));
}

function relationshipThreadTitle(input: {
  readonly title: string;
  readonly isSubagent: boolean;
}): string {
  if (!input.isSubagent) return input.title;
  return formatSubagentDisplayTitle(input.title);
}

/** The full title, since the row truncates it, with what a click does. */
function LineageTooltipContent(props: { readonly title: string; readonly hint: ReactNode }) {
  return (
    <>
      <span className="block text-meta" dir={textDirection(props.title)}>
        {props.title}
      </span>
      <span className="block text-muted-foreground">{props.hint}</span>
    </>
  );
}

function LineageSubagentTooltip({
  childRef,
  ...props
}: Omit<ComponentProps<typeof SubagentTooltipContent>, "provider"> & {
  readonly childRef: ScopedThreadRef;
}) {
  // Idle children may be omitted from the shell. Read their family only while the card is open.
  const family = useEnvironmentQuery(
    props.origin === "app_owned" && props.childThread === undefined
      ? orchestrationEnvironment.threadFamily({
          environmentId: childRef.environmentId,
          input: { threadId: childRef.threadId },
        })
      : null,
  );
  const child =
    props.childThread ?? family.data?.threads.find((thread) => thread.id === childRef.threadId);
  const selection = props.origin === "app_owned" ? child?.modelSelection : undefined;
  const providerInstanceId = selection?.instanceId ?? props.providerInstanceId;
  const provider = props.providers?.find((provider) => provider.instanceId === providerInstanceId);
  return (
    <SubagentTooltipContent
      {...props}
      model={selection?.model ?? props.model}
      providerInstanceId={providerInstanceId}
      modelSelection={selection ?? props.modelSelection}
      provider={provider}
      driver={provider?.driver ?? props.driver}
      childThread={child}
    />
  );
}

/**
 * A task delegated to a linked environment. It has no thread here, so it opens the thread there:
 * in place when this client is connected to that environment, else read-only through this one.
 */
function RemoteSubagentRow(props: {
  readonly agent: RemoteSubagent;
  /** The thread that delegated the task; its environment holds the link and its panel shows the read. */
  readonly parentRef: ScopedThreadRef;
  readonly provider: ServerProvider | undefined;
  readonly anyInstanceBadge: boolean;
  readonly soloMeta?: DuetSoloTaskMeta | undefined;
  /** Whether a section heading above already names the row's status. */
  readonly sectioned: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { remoteChild } = props.agent;
  const childRef = scopeThreadRef(remoteChild.environmentId, remoteChild.threadId);
  const child = useQuietThreadShell(childRef);
  const connected = useEnvironment(remoteChild.environmentId)?.connection.phase === "connected";
  const titles = useEnvironmentQuery(
    connected && child === null
      ? orchestrationEnvironment.threadTitles({
          environmentId: childRef.environmentId,
          input: { threadIds: [childRef.threadId] },
        })
      : null,
  );
  const status = props.agent.status;
  const failed = status === "failed";
  const title = relationshipThreadTitle({
    title: child?.title ?? titles.data?.[childRef.threadId] ?? props.agent.title ?? gt`Subagent`,
    isSubagent: true,
  });
  const soloNeedsInput = props.soloMeta?.status === "needs-input";
  const soloWorking =
    props.soloMeta?.status === "working" || props.soloMeta?.status === "scheduled";
  const soloOutcome =
    props.soloMeta?.status === "ready" ||
    props.soloMeta?.status === "done" ||
    props.soloMeta?.status === "failed" ||
    props.soloMeta?.status === "stopped";
  const soloStatusLabel = soloNeedsInput
    ? props.soloMeta?.needsApproval === true
      ? gt`Needs approval`
      : gt`Needs input`
    : props.soloMeta?.status === "failed"
      ? gt({ context: "agent status" })`Failed`
      : props.soloMeta?.status === "stopped"
        ? gt({ context: "agent status" })`Stopped`
        : props.soloMeta?.status === "working"
          ? gt`Working`
          : props.soloMeta?.status === "scheduled"
            ? gt({ context: "Solo row status, accepted but not started" })`Queued`
            : gt({ context: "agent status" })`Done`;
  const running =
    !soloNeedsInput &&
    !soloWorking &&
    !soloOutcome &&
    (status === "pending" || status === "running" || status === "waiting");
  const [timing] = projectedSubagentsToRuntime([props.agent]);
  const machine = useEnvironmentMachines().get(remoteChild.environmentId) ?? "server";
  const providerModel = props.provider?.models.find((model) => model.slug === props.agent.model);
  const modelLabel = providerModel
    ? getTriggerDisplayModelName(providerModel, props.provider?.driver)
    : props.agent.model
      ? formatModelSlugName(props.agent.model)
      : null;
  // Older servers keep no selection on a remote task; the thread there still knows its own.
  const remoteThread = useQuietThreadShell(
    scopeThreadRef(remoteChild.environmentId, remoteChild.threadId),
  );
  const modelSelection = props.agent.modelSelection ?? remoteThread?.modelSelection;
  const effort = props.agent.model
    ? formatSubagentEffort({
        modelSlug: props.agent.model,
        modelSelection,
        provider: props.provider,
      })
    : null;
  // Same two lines as a local child: title and state, then where and what it runs on, and its time.
  const opener = useLinkedThreadOpener(props.parentRef, remoteChild, title, {
    offerLinkedPanel: !!props.soloMeta,
  });
  const soloTrigger = useDuetThreadTrigger(props.parentRef, null, opener);
  const trigger = useSideThreadTrigger();
  return (
    <li className="group relative flex min-h-9 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              className={THREAD_LINEAGE_ROW_CLASS}
              {...(props.soloMeta
                ? soloTrigger
                : opener
                  ? trigger(opener.open, { panel: opener.mode === "linked" })
                  : {})}
            />
          }
        >
          <ThreadRelationshipIcon
            // The task's own driver here is only a "remote" label.
            driver={props.provider?.driver}
            provider={props.provider}
            anyInstanceBadge={props.anyInstanceBadge}
            fallbackIcon={BotIcon}
            // The machine it runs on rides the logo, so the second line lines up with local rows.
            badge={
              <EnvironmentMachineIcon
                kind={machine}
                aria-label={gt`On ${{ label: remoteChild.label }}`}
                className="size-2.5"
              />
            }
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-left text-label leading-4">
                {title}
              </span>
              {(failed && !soloNeedsInput && !soloWorking && !soloOutcome) || running ? (
                <span className={THREAD_DETAILS_PANEL_META_CLASS}>
                  {failed && !soloNeedsInput && !soloWorking && !soloOutcome ? (
                    <span className="text-destructive-foreground">
                      <T context="agent status">Failed</T>
                    </span>
                  ) : (
                    <Spinner
                      size="xs"
                      tone="muted"
                      aria-label={gt({ context: "agent status" })`Running`}
                    />
                  )}
                </span>
              ) : null}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-caption leading-4 text-muted-foreground">
              <SoloMetaParts
                model={props.agent.model ? modelLabel : null}
                effort={effort}
                speed={props.soloMeta ? modelSelectionSpeed(modelSelection) : null}
                compact
              />
              {failed && !soloNeedsInput && !soloWorking && !soloOutcome ? null : (
                <span className={THREAD_DETAILS_PANEL_META_CLASS}>
                  {props.soloMeta && (soloNeedsInput || soloWorking || soloOutcome) ? (
                    <SoloStatusTime
                      time={soloTimeInput(props.soloMeta)}
                      status={
                        <SoloStatusWord status={props.soloMeta.status}>
                          {soloStatusLabel}
                        </SoloStatusWord>
                      }
                      section={props.sectioned ? duetRowSection(props.soloMeta) : null}
                    />
                  ) : timing && deriveSubagentElapsedMs(timing, 0) !== null ? (
                    <AgentElapsed agent={timing} compact />
                  ) : running ? null : (
                    threadRelationshipStatusLabel(status, m)
                  )}
                </span>
              )}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          <LineageTooltipContent
            title={title}
            hint={
              opener?.mode === "linked"
                ? gt`Read the thread on ${{ label: remoteChild.label }}`
                : gt`Open on ${{ label: remoteChild.label }}`
            }
          />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/**
 * Scratch work this conversation launched on a linked environment. It opens the destination thread
 * there, and shows when its status was last confirmed whenever that status is not live.
 */
function ScratchLineageRow(props: {
  readonly row: CaptainScratchLineageRow;
  readonly panelRef: ScopedThreadRef;
  readonly anyInstanceBadge: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { entry, status, live } = props.row;
  const { destination } = entry;
  const nowMs = Date.parse(`${useNowMinute(!live)}Z`);
  const machine = useEnvironmentMachines().get(destination.environmentId) ?? "server";
  const deleted = status === "deleted";
  const opener = useLinkedThreadOpener(
    props.panelRef,
    deleted ? undefined : destination,
    entry.state.title,
  );
  const trigger = useSideThreadTrigger();
  const statusLabel = captainScratchStatusLabel(status, m);
  const confirmed = live
    ? null
    : gt`Last confirmed ${{
        time: formatRelativeElapsed(Math.max(0, nowMs - Date.parse(entry.lastConfirmedAt)), m)
          .label,
      }}`;
  return (
    <li className="group relative flex min-h-9 items-center rounded-lg" data-scratch-lineage-row>
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              className={THREAD_LINEAGE_ROW_CLASS}
              aria-label={[entry.state.title, destination.label, statusLabel, confirmed]
                .filter((part) => part !== null)
                .join(", ")}
              aria-disabled={opener === null || undefined}
              {...(opener ? trigger(opener.open, { panel: opener.mode === "linked" }) : {})}
            />
          }
        >
          <ThreadRelationshipIcon
            anyInstanceBadge={props.anyInstanceBadge}
            fallbackIcon={MessageSquareDashedIcon}
            badge={
              <EnvironmentMachineIcon
                kind={machine}
                aria-label={gt`On ${{ label: destination.label }}`}
                className="size-2.5"
              />
            }
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-left text-label leading-4">
                {entry.state.title}
              </span>
              {live && status === "working" ? (
                <span className={THREAD_DETAILS_PANEL_META_CLASS}>
                  <Spinner size="xs" tone="muted" aria-label={statusLabel} />
                </span>
              ) : null}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-caption leading-4 text-muted-foreground">
              <span className="min-w-0 truncate">{destination.label}</span>
              <span className={THREAD_DETAILS_PANEL_META_CLASS}>
                <span
                  className={
                    live && status === "failed"
                      ? "shrink-0 text-destructive-foreground"
                      : "shrink-0"
                  }
                >
                  {statusLabel}
                </span>
                {confirmed === null ? null : <span className="shrink-0">{confirmed}</span>}
              </span>
            </span>
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          <LineageTooltipContent
            title={entry.state.title}
            hint={
              deleted
                ? gt`Deleted on ${{ label: destination.label }}`
                : opener?.mode === "linked"
                  ? gt`Read the thread on ${{ label: destination.label }}`
                  : gt`Open on ${{ label: destination.label }}`
            }
          />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/**
 * The thread on a linked environment whose agent delegated this one. It opens
 * there when this client is connected to that environment.
 */
function DelegatedFromRow(props: {
  readonly delegatedFrom: OrchestrationV2DelegatedFrom;
  readonly fallbackLabel: string | undefined;
  readonly anyInstanceBadge: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const { delegatedFrom } = props;
  const environment = useEnvironment(delegatedFrom.environmentId);
  const parentRef = scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const parent = useQuietThreadShell(parentRef);
  const readParent = useAtomCommand(threadTitlesRead);
  const [opening, setOpening] = useState(false);
  const label = environment?.label ?? props.fallbackLabel;
  const title = parent?.title ?? delegatedFrom.title;
  // The parent may have been deleted there since delegation, and the shell can't
  // tell a deleted parent from one this client never loaded, so ask its environment.
  const openParent = async () => {
    if (opening) return;
    setOpening(true);
    const location = router.latestLocation;
    const result = await readParent({
      environmentId: delegatedFrom.environmentId,
      input: { threadIds: [delegatedFrom.threadId] },
    });
    setOpening(false);
    // The read can outlast the user's stay on this thread; a late answer must not pull them back.
    if (router.latestLocation !== location) return;
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not open the parent thread` });
      return;
    }
    // Deleted and unknown threads are absent from the titles.
    if (result.value[delegatedFrom.threadId] === undefined) {
      toastManager.add({ type: "info", title: gt`The parent thread was deleted` });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(parentRef),
    });
  };
  return (
    <li className="group relative flex min-h-9 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              className="h-9 min-h-9 sm:min-h-9"
              aria-disabled={environment === null || undefined}
              onClick={() => {
                if (environment === null) return;
                void openParent();
              }}
            />
          }
        >
          <ThreadRelationshipIcon
            anyInstanceBadge={props.anyInstanceBadge}
            fallbackIcon={CornerLeftUpIcon}
            status={null}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-left text-label text-strong-foreground">
              {title}
            </span>
          </span>
          {label ? (
            <span className="max-w-1/2 shrink-0 truncate whitespace-nowrap text-caption text-muted-foreground">
              <T>
                on <Var>{label}</Var>
              </T>
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="left">
          <LineageTooltipContent
            title={title}
            hint={
              environment === null
                ? label
                  ? gt`Delegated from ${{ label }}. Connect to it to open the parent thread.`
                  : gt`Delegated from a linked environment. Connect to it to open the parent thread.`
                : gt`Open parent agent on ${{ label: environment.label }}`
            }
          />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

function useThreadLineage(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly profileCaptain?: Captain;
  readonly showLineage?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const currentCaptain = useCaptain(ref);
  const captain = props.profileCaptain ?? currentCaptain;
  const solos = useDuetSolos(ref, captain);
  const scratchRows = useCaptainScratchLineage(ref);
  const nowMs = Date.parse(`${useNowMinute(captain !== undefined)}Z`);
  const projection = useQuietThreadProjection(ref)?.projection ?? null;
  const providersByEnvironment = useEnvironmentProviders();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const relationshipShells = useThreadRelationshipShells(ref);
  const connectedShells = useQuietThreadShellsWhen(captain !== undefined);
  const hiddenKeys = useHiddenThreadKeys();
  const hidingAnywhere = useAnyEnvironmentHiding();
  const allProjects = useProjects();
  const archived = useArchivedThreadSnapshots([props.environmentId]);
  const archivedShells = archived.snapshots.find(
    (entry) => entry.environmentId === props.environmentId,
  )?.snapshot.threads;
  const currentThread =
    projection?.thread ??
    relationshipShells.find((thread) => thread.id === props.threadId) ??
    archivedShells?.find((thread) => thread.id === props.threadId);
  const parentThreadId =
    currentThread?.forkedFrom?.type === "run"
      ? currentThread.forkedFrom.threadId
      : currentThread?.lineage.parentThreadId;
  const parentShell = parentThreadId
    ? (relationshipShells.find((thread) => thread.id === parentThreadId) ??
      archivedShells?.find((thread) => thread.id === parentThreadId))
    : undefined;
  const parentRef =
    parentShell && isProviderNativeSubagentThread(parentShell)
      ? scopeThreadRef(props.environmentId, parentShell.id)
      : null;
  const parentProjection = useQuietThreadProjection(parentRef)?.projection;
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const trigger = useSideThreadTrigger();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack);
  const stopSession = useAtomCommand(threadEnvironment.stopSession);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );
  const [busyAction, setBusyAction] = useState<"merge" | "detach" | null>(null);
  const mergeErrorToastId = useRef<string | null>(null);
  const detachErrorToastId = useRef<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [expandedPreviousKey, setExpandedPreviousKey] = useState<string | null>(null);
  const threadScopeKey = scopedThreadKey(ref);
  const previousExpanded = expandedPreviousKey === threadScopeKey;
  // Derive graphs after hooks to preserve their compiler cache.
  const providers = providersByEnvironment.get(props.environmentId);
  const connectedShellByKey = new Map(
    connectedShells.map((thread) => [
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const derivedProviderEntries = deriveProviderInstanceEntries(providers ?? []);
  const providerEntries = settings
    ? applyProviderInstanceSettings(
        derivedProviderEntries,
        settings,
        currentThread?.projectId ?? null,
      )
    : derivedProviderEntries;
  const projects = allProjects.filter((project) => project.environmentId === props.environmentId);
  const parentNativeStatus = parentProjection
    ? deriveProviderSubagentStatus(parentProjection)?.status
    : undefined;
  const projected = projection?.subagents ?? [];
  const rawSubagentsByThreadId = new Map(
    projected
      .filter((subagent) => subagent.childThreadId !== null)
      .map((subagent) => [subagent.childThreadId, subagent]),
  );
  const runtimeSubagents = projectedSubagentsToRuntime(projected);
  const byId = new Map(runtimeSubagents.map((agent) => [agent.id, agent]));
  const subagentsByThreadId = new Map(
    [...selectLatestSubagentsByChildThread(projected).entries()].map(
      ([childThreadId, subagent]) => [
        childThreadId,
        {
          ...byId.get(subagent.id)!,
          id: subagent.id,
          threadId: subagent.threadId,
          runId: subagent.runId,
          nativeTaskRef: subagent.nativeTaskRef,
          nativeStatus: subagent.status,
          driver: subagent.driver,
          providerInstanceId: subagent.providerInstanceId,
          origin: subagent.origin,
          modelSelection: subagent.modelSelection,
        },
      ],
    ),
  );
  const workflowGroupsById = new Map(
    deriveWorkflowGroups(runtimeSubagents, m).map((group) => [group.workflow.id, group]),
  );
  const shells: ReadonlyArray<OrchestrationV2ThreadShell> = [
    ...relationshipShells,
    ...(archivedShells ?? []),
  ];
  const graph = deriveThreadRelationshipGraph({ threads: shells, projection });
  const isHiddenRelation = (threadId: ThreadId) =>
    hiddenKeys.has(threadKey({ environmentId: props.environmentId, threadId }));
  // While hiding, an unloaded parent, fork or transfer may be hidden; unloaded subagent
  // children (idle, left out of the shell) follow this visible thread, so they stay.
  const isHiddenUnloadedRelation = (row: { threadId: ThreadId; edge: ThreadRelationshipEdge }) =>
    hidingAnywhere &&
    graph.nodes.get(row.threadId)?.missing === true &&
    (row.edge.kind !== "subagent" || isParentThreadRelationship(row.edge, props.threadId));
  const currentProject = projects.find((project) => project.id === currentThread?.projectId);
  const latestMergeBackRun = projection === null ? null : resolveLatestMergeBackRun(projection);
  const mergeTargetThreadId = resolveMergeBackTargetThreadId(projection);
  const relationshipRows = orderWebThreadLineageRows({
    graph,
    rows: immediateThreadRelationships(graph, props.threadId),
    currentThreadId: props.threadId,
    mergeTargetThreadId,
  })
    // The graph rebuilds missing parents from lineage, so filter the rows it returns.
    .filter((row) => !isHiddenRelation(row.threadId) && !isHiddenUnloadedRelation(row))
    .map((row) => {
      const agent =
        row.edge.kind === "subagent" && !isParentThreadRelationship(row.edge, props.threadId)
          ? subagentsByThreadId.get(row.threadId)
          : undefined;
      const workflowGroup = agent === undefined ? undefined : workflowGroupsById.get(agent.id);
      return workflowGroup === undefined
        ? row
        : { ...row, edge: { ...row.edge, status: workflowGroup.workflow.status } };
    });
  const canMerge = mergeTargetThreadId !== null && latestMergeBackRun !== null;
  const unlistedThreadIds = relationshipRows
    .filter(
      ({ threadId, edge }) =>
        !relationshipShells.some((thread) => thread.id === threadId) &&
        (edge.kind !== "subagent" || !subagentsByThreadId.get(threadId)?.title),
    )
    .map(({ threadId }) => threadId);
  const threadTitles = useEnvironmentQuery(
    unlistedThreadIds.length === 0
      ? null
      : orchestrationEnvironment.threadTitles({
          environmentId: props.environmentId,
          input: { threadIds: unlistedThreadIds },
        }),
  );
  const resolvedThreadTitles = threadTitles.data ?? {};
  // Transfers can outlive their endpoints, so wait for the lookup before rendering a transfer-only row.
  const visibleRelationships = relationshipRows.filter(
    ({ threadId, edge }) =>
      edge.kind === "subagent" ||
      !unlistedThreadIds.includes(threadId) ||
      Object.hasOwn(resolvedThreadTitles, threadId) ||
      ((!threadTitles.isSuccess || threadTitles.isPending) &&
        (edge.kind !== "transfer" ||
          graph.nodes.get(threadId)?.missing !== true ||
          threadTitles.error !== null)),
  );
  const canDetach = canOperate && projection !== null && canDetachThreadProviderSession(projection);

  const {
    related = [],
    active = [],
    previous = [],
    sideChats = [],
  } = groupBy(visibleRelationships, ({ threadId, edge }) => {
    const isParent = isParentThreadRelationship(edge, props.threadId);
    if (!isParent && graph.nodes.get(threadId)?.thread?.lineage.sideChat === true)
      return "sideChats";
    if (edge.kind !== "subagent" || isParent) return "related";
    return isFinishedAgentStatus(edge.status) ? "previous" : "active";
  });
  const liveShellIds = new Set(relationshipShells.map((thread) => thread.id));
  const hasOmittedAppOwnedChild = (rows: ReadonlyArray<ThreadRelationshipWalkRow>) =>
    rows.some(({ threadId, edge }) => {
      if (edge.kind !== "subagent" || isParentThreadRelationship(edge, props.threadId)) {
        return false;
      }
      const subagent = subagentsByThreadId.get(threadId);
      return subagent?.origin === "app_owned" && !liveShellIds.has(threadId);
    });
  // Idle children are omitted from the shell. Load the family once an omitted child row is visible
  // (typically when Previous agents is expanded).
  const family = useEnvironmentQuery(
    props.showLineage !== false &&
      (hasOmittedAppOwnedChild(active) || (previousExpanded && hasOmittedAppOwnedChild(previous)))
      ? orchestrationEnvironment.threadFamily({
          environmentId: props.environmentId,
          input: { threadId: props.threadId },
        })
      : null,
  );
  const familyShellById = new Map(
    (family.data?.threads ?? []).map((thread) => [thread.id, thread]),
  );
  const reopened = useReopenedRemoteTasks(ref);
  const { remoteActive = [], remotePrevious = [] } = groupBy(
    (projection?.subagents ?? [])
      .filter((agent): agent is RemoteSubagent => agent.remoteChild !== undefined)
      // A reopened task runs again; its recorded times belong to the earlier run.
      .map((remote) => ({
        remote: reopened.has(remote.id)
          ? { ...remote, status: "running" as const, startedAt: null }
          : remote,
      })),
    ({ remote }) => (isFinishedAgentStatus(remote.status) ? "remotePrevious" : "remoteActive"),
  );
  const soloMetaForRow = (row: LineageRow): DuetSoloTaskMeta | null => {
    if ("remote" in row) {
      if (row.remote.origin !== "app_owned") return null;
      const childRef = scopeThreadRef(
        row.remote.remoteChild.environmentId,
        row.remote.remoteChild.threadId,
      );
      const thread = connectedShellByKey.get(threadKey(childRef)) ?? null;
      const status = captainLocalTaskStatus(thread, row.remote);
      return {
        status,
        activityAtMs: captainTaskActivityMs({ status, thread, subagent: row.remote }),
        finishedAtMs: captainTaskFinishedMs({ thread, subagent: row.remote }),
        needsApproval:
          thread?.hasPendingApprovals === true || thread?.pendingSubagentRequest === "approval",
      };
    }
    if (row.edge.kind !== "subagent" || isParentThreadRelationship(row.edge, props.threadId))
      return null;
    const shell = graph.nodes.get(row.threadId)?.thread;
    const subagent = rawSubagentsByThreadId.get(row.threadId);
    if (subagent !== undefined) {
      if (subagent.origin !== "app_owned") return null;
    } else if (shell == null || isProviderNativeSubagentThread(shell)) {
      return null;
    }
    const thread =
      shell == null
        ? null
        : (connectedShellByKey.get(
            threadKey({ environmentId: ref.environmentId, threadId: shell.id }),
          ) ?? presentThreadShell(ref.environmentId, shell));
    const status = captainLocalTaskStatus(thread, subagent ?? null);
    return {
      status,
      activityAtMs: captainTaskActivityMs({ status, thread, subagent }),
      finishedAtMs: captainTaskFinishedMs({ thread, subagent }),
      needsApproval:
        thread?.hasPendingApprovals === true || thread?.pendingSubagentRequest === "approval",
    };
  };
  const soloMetaByRowKey = new Map<string, DuetSoloTaskMeta>();
  const activeRows: LineageRow[] = [];
  const previousRows: LineageRow[] = [];
  const duetNeedsYouRows: LineageRow[] = [];
  const duetWorkingRows: LineageRow[] = [];
  const duetFinishedRows: LineageRow[] = [];
  const classifyDuetRow = (row: LineageRow, fallbackRows: LineageRow[]) => {
    const meta = soloMetaForRow(row);
    if (meta === null) {
      fallbackRows.push(row);
      return;
    }
    soloMetaByRowKey.set(lineageRowKey(row), meta);
    if (meta.status === "needs-input") {
      duetNeedsYouRows.push(row);
    } else if (meta.status === "working" || meta.status === "scheduled") {
      duetWorkingRows.push(row);
    } else if (
      (meta.status === "ready" ||
        meta.status === "done" ||
        meta.status === "failed" ||
        meta.status === "stopped") &&
      meta.finishedAtMs !== null &&
      meta.finishedAtMs >= nowMs - DUET_RECENTLY_FINISHED_WINDOW_MS
    ) {
      duetFinishedRows.push(row);
    }
  };
  if (captain === undefined) {
    activeRows.push(...active, ...remoteActive);
    previousRows.push(...previous, ...remotePrevious);
  } else {
    for (const row of active) classifyDuetRow(row, activeRows);
    for (const row of remoteActive) classifyDuetRow(row, activeRows);
    for (const row of previous) classifyDuetRow(row, previousRows);
    for (const row of remotePrevious) classifyDuetRow(row, previousRows);
    const compareByActivity = (left: LineageRow, right: LineageRow) =>
      (soloMetaByRowKey.get(lineageRowKey(right))?.activityAtMs ?? 0) -
      (soloMetaByRowKey.get(lineageRowKey(left))?.activityAtMs ?? 0);
    const outcomeMs = (row: LineageRow) => {
      const meta = soloMetaByRowKey.get(lineageRowKey(row));
      return meta?.finishedAtMs ?? 0;
    };
    duetNeedsYouRows.sort(compareByActivity);
    duetWorkingRows.sort(compareByActivity);
    duetFinishedRows.sort((left, right) => outcomeMs(right) - outcomeMs(left));
  }
  const duetSoloSections =
    captain === undefined
      ? []
      : [
          { id: "needs-you", label: gt`Needs you`, rows: duetNeedsYouRows },
          { id: "working", label: gt`Working`, rows: duetWorkingRows },
          {
            id: "recently-finished",
            label: gt`Recently finished`,
            rows: duetFinishedRows.slice(0, DUET_RECENTLY_FINISHED_LIMIT),
          },
        ].filter((section) => section.rows.length > 0);
  const groups: ReadonlyArray<{
    id: string;
    label: string | null;
    rows: ReadonlyArray<LineageRow>;
  }> = [
    { id: "related", label: null, rows: related },
    { id: "active", label: null, rows: activeRows },
    { id: "previous", label: gt`Previous agents`, rows: previousRows },
  ];
  const hasSubagents =
    active.length > 0 ||
    previous.length > 0 ||
    remoteActive.length > 0 ||
    remotePrevious.length > 0 ||
    projected.length > 0;
  const unlinkedRunningCount =
    projection?.subagents.filter(
      (agent) =>
        agent.remoteChild === undefined &&
        agent.childThreadId === null &&
        agent.status === "running",
    ).length ?? 0;

  // Idle children can be omitted from the shell; opening one loads its own detail.
  // A child opens as a ghost tab beside this thread's tab; the parent opens as any thread does.
  const openThread = (threadId: ThreadId) => {
    const routeRef = resolveThreadOpenRoute(
      scopeThreadRef(props.environmentId, threadId),
      graph.nodes.get(threadId)?.thread ?? null,
      view !== window,
    );
    if (routeRef.threadId === ref.threadId) return;
    const open = () =>
      navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(routeRef),
      });
    const isParent = relationshipRows.some(
      (row) => row.threadId === threadId && isParentThreadRelationship(row.edge, props.threadId),
    );
    // A side chat routes to its parent's tab instead of a ghost of its own.
    void (isParent || routeRef.threadId !== threadId
      ? open()
      : runInNewLayoutTab(open, { ghostOf: ref }));
  };

  // A subagent or side chat of this thread opens beside it or in its place, as the click asks.
  const openSideThreadRow = (threadId: ThreadId, intent: SideThreadOpenIntent) => {
    openSideThread({
      threadRef: scopeThreadRef(props.environmentId, threadId),
      panelRef: ref,
      intent,
      navigate: (threadRef) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }),
    });
  };

  const merge = async () => {
    if (!latestMergeBackRun || mergeTargetThreadId === null || busyAction !== null) return;
    if (mergeErrorToastId.current !== null) {
      toastManager.close(mergeErrorToastId.current);
      mergeErrorToastId.current = null;
    }
    setBusyAction("merge");
    const result = await mergeBack({
      environmentId: props.environmentId,
      input: {
        sourceThreadId: props.threadId,
        targetThreadId: mergeTargetThreadId,
        runId: latestMergeBackRun.id,
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      mergeErrorToastId.current = toastManager.add({
        type: "error",
        title: gt`Could not merge back`,
      });
      return;
    }
    openThread(mergeTargetThreadId);
  };

  const detach = async () => {
    if (!canDetach || busyAction !== null) return;
    if (detachErrorToastId.current !== null) {
      toastManager.close(detachErrorToastId.current);
      detachErrorToastId.current = null;
    }
    setBusyAction("detach");
    const result = await stopSession({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      detachErrorToastId.current = toastManager.add({
        type: "error",
        title: gt`Could not disconnect agent session`,
      });
    }
  };

  const stopSubagent = async (
    childThreadId: ThreadId,
    agent: Pick<OrchestrationV2Subagent, "id" | "threadId">,
  ) => {
    if (stoppingId !== null) return;
    setStoppingId(childThreadId);
    const result = await interruptTurn({
      environmentId: props.environmentId,
      input: { threadId: agent.threadId, subagentId: agent.id },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop subagent` });
    }
  };

  const stopWorkflow = async (subagentId: string) => {
    if (stoppingId !== null) return;
    setStoppingId(subagentId);
    const result = await stopWorkflowCommand({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, subagentId: NodeId.make(subagentId) },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop workflow` });
    }
  };

  const parentTitle =
    mergeTargetThreadId === null
      ? null
      : isHiddenRelation(mergeTargetThreadId)
        ? null
        : (graph.nodes.get(mergeTargetThreadId)?.thread?.title ?? null);

  return {
    ref,
    parentRef,
    parentNativeStatus,
    liveShellIds,
    familyShellById,
    previousExpanded,
    setExpandedPreviousKey,
    threadScopeKey,
    view,
    hasSubagents,
    graph,
    projects,
    providers,
    providerEntries,
    providersByEnvironment,
    subagentsByThreadId,
    resolvedThreadTitles,
    currentThread,
    currentProject,
    groups,
    duetSoloSections,
    solos,
    soloMetaByRowKey,
    scratchRows,
    duetId: captain?.id,
    nowMs,
    sideChats,
    unlinkedRunningCount,
    mergeTargetThreadId,
    latestMergeBackRun,
    canMerge,
    canDetach,
    busyAction,
    parentTitle,
    openThread,
    openSideThreadRow,
    trigger,
    merge,
    detach,
    stoppingId,
    workflowGroupsById,
    canOperateWorkflow,
    stopWorkflow,
    stopSubagent,
  };
}

function soloModelLabel(model: string, provider: ServerProvider | undefined) {
  const selectedModel = provider?.models.find((entry) => entry.slug === model);
  return selectedModel
    ? getTriggerDisplayModelName(selectedModel, provider?.driver)
    : formatModelSlugName(model);
}

function lineageModelLabel(model: string, providerEntry: ProviderInstanceEntry | undefined) {
  const selectedModel = providerEntry?.models.find((entry) => entry.slug === model);
  return selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : formatModelSlugName(model);
}

export function ThreadRelationshipsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly showLineage?: boolean;
  readonly showSideChats?: boolean;
  readonly presentation?: "profile";
  /** Draws Lineage as one card with no tray. */
  readonly flat?: boolean;
}) {
  const {
    ref,
    parentRef,
    parentNativeStatus,
    liveShellIds,
    familyShellById,
    previousExpanded,
    setExpandedPreviousKey,
    threadScopeKey,
    view,
    hasSubagents,
    graph,
    projects,
    providers,
    providerEntries,
    providersByEnvironment,
    subagentsByThreadId,
    resolvedThreadTitles,
    currentThread,
    currentProject,
    groups,
    duetSoloSections,
    solos,
    soloMetaByRowKey,
    scratchRows,
    duetId,
    nowMs,
    sideChats,
    unlinkedRunningCount,
    mergeTargetThreadId,
    latestMergeBackRun,
    canMerge,
    canDetach,
    busyAction,
    parentTitle,
    openThread,
    openSideThreadRow,
    trigger,
    merge,
    detach,
    stoppingId,
    workflowGroupsById,
    canOperateWorkflow,
    stopWorkflow,
    stopSubagent,
  } = useThreadLineage(props);
  const gt = useGT();
  const m = useMessages();
  const subagentsOpen = useRightPanelStore((state) => {
    const stored = selectThreadRightPanelState(state.byThreadKey, rightPanelHostRef(ref));
    const panel = view !== window ? withoutConversationSurfaces(stored) : stored;
    return panel.isOpen && panel.activeSurfaceId === "subagents";
  });
  const toggleSubagents = () => {
    const panels = useRightPanelStore.getState();
    if (subagentsOpen) {
      panels.setMaximized(rightPanelHostRef(ref), false);
      panels.close(ref);
      // Closing the panel can remount this button in the inline details card.
      requestWorkspaceFocus(
        {
          area: "details",
          selector: '[data-thread-details-panel="inline"] [data-lineage-subagents]',
        },
        view.document,
      );
    } else {
      panels.open(ref, "subagents");
    }
  };
  const onToggleSubagents = useStableCallback(toggleSubagents);

  const duetParent = duetId !== undefined;
  const soloTrigger = useDuetThreadTriggers(ref);
  const profile = props.presentation === "profile";
  const delegatedFrom = currentThread?.delegatedFrom;

  // The card lists this thread's relatives, never the thread itself, and stays hidden with none.
  const hasRelatives =
    delegatedFrom !== undefined ||
    groups.some((group) => group.rows.length > 0) ||
    duetSoloSections.length > 0 ||
    scratchRows.length > 0 ||
    duetParent ||
    unlinkedRunningCount > 0;
  const lineageVisible = (props.showLineage ?? true) && currentThread !== undefined && hasRelatives;
  const sideChatsVisible = (props.showSideChats ?? true) && sideChats.length > 0;
  const runningSideChats = sideChats.filter(({ edge }) => edge.status === "running").length;
  const runningAgents =
    unlinkedRunningCount +
    (groups.find((group) => group.id === "active")?.rows.length ?? 0) +
    (solos?.working ?? 0);

  if (!lineageVisible && !sideChatsVisible) {
    return null;
  }

  const renderRelationshipRow = ({ threadId, edge }: ThreadRelationshipWalkRow) => {
    const node = graph.nodes.get(threadId);
    // The family read is fresher than an archived snapshot's copy of an omitted child.
    const childThread =
      (liveShellIds.has(threadId) ? node?.thread : familyShellById.get(threadId)) ??
      node?.thread ??
      null;
    const isSubagent = edge.kind === "subagent";
    const isMergeTarget = threadId === mergeTargetThreadId;
    const isParent = isParentThreadRelationship(edge, props.threadId);
    const rowStatus =
      (isParent && threadId === parentRef?.threadId
        ? (node?.thread?.activityRunStatus ?? parentNativeStatus)
        : undefined) ?? threadRelationshipRowStatus(graph, { threadId, edge });
    const RelationshipIcon = isParent
      ? CornerLeftUpIcon
      : isSubagent
        ? BotIcon
        : node?.thread?.lineage.sideChat === true
          ? MessagesSquareIcon
          : GitForkIcon;

    const projectedAgent = isSubagent && !isParent ? subagentsByThreadId.get(threadId) : undefined;
    const soloMeta = duetParent ? soloMetaByRowKey.get(`thread:${threadId}`) : undefined;
    const soloNeedsInput = soloMeta?.status === "needs-input";
    const soloWorking = soloMeta?.status === "working" || soloMeta?.status === "scheduled";
    const soloOutcome =
      soloMeta?.status === "ready" ||
      soloMeta?.status === "done" ||
      soloMeta?.status === "failed" ||
      soloMeta?.status === "stopped";
    const soloStatusLabel = soloNeedsInput
      ? soloMeta.needsApproval
        ? gt`Needs approval`
        : gt`Needs input`
      : soloMeta?.status === "failed"
        ? gt({ context: "agent status" })`Failed`
        : soloMeta?.status === "stopped"
          ? gt({ context: "agent status" })`Stopped`
          : soloMeta?.status === "working"
            ? gt`Working`
            : soloMeta?.status === "scheduled"
              ? gt({ context: "Solo row status, accepted but not started" })`Queued`
              : gt({ context: "agent status" })`Done`;
    const workflowGroup =
      projectedAgent === undefined ? undefined : workflowGroupsById.get(projectedAgent.id);
    const agent = workflowGroup
      ? projectedAgent
      : (reconcileProjectedSubagent(projectedAgent, childThread) ?? undefined);
    const failed = rowStatus === "failed" || rowStatus === "error";
    // A child agent shows its state; parents, forks and transfers are named on the second line.
    const childAgent = isSubagent && !isParent;
    const running =
      childAgent &&
      !soloNeedsInput &&
      !soloWorking &&
      !soloOutcome &&
      (rowStatus === "running" || rowStatus === "in_progress");
    const childFailed = childAgent && !soloNeedsInput && !soloWorking && !soloOutcome && failed;
    const canStop =
      agent &&
      (agent.origin === "app_owned" ||
        (agent.origin === "provider_native" &&
          agent.driver === "claudeAgent" &&
          agent.runId != null &&
          agent.nativeTaskRef?.strength === "strong" &&
          agent.nativeTaskRef.nativeId !== null &&
          ["pending", "running", "waiting"].includes(agent.nativeStatus))) &&
      agent.startedAt &&
      ["pending", "running", "waiting"].includes(agent.status);
    const threadTitle = relationshipThreadTitle({
      title:
        workflowGroup?.workflow.workflowName ??
        // Fresher than an archived snapshot's copy.
        (Object.hasOwn(resolvedThreadTitles, threadId)
          ? resolvedThreadTitles[threadId]
          : undefined) ??
        childThread?.title ??
        agent?.title ??
        threadId,
      isSubagent,
    });
    const childSelection = agent?.origin === "app_owned" ? childThread?.modelSelection : undefined;
    const providerInstanceId =
      childSelection?.instanceId ?? agent?.providerInstanceId ?? childThread?.providerInstanceId;
    const provider = providers?.find((entry) => entry.instanceId === providerInstanceId);
    const providerDriver = provider?.driver ?? agent?.driver;
    const providerEntry = providerEntries.find((entry) => entry.instanceId === providerInstanceId);
    const canStopWorkflow =
      canOperateWorkflow &&
      workflowGroup?.workflow.status === "running" &&
      agent?.origin === "provider_native" &&
      providerDriver === "claudeAgent";
    const trailingVisibilityClass = (workflowGroup ? canStopWorkflow : canStop)
      ? "group-hover:opacity-0 group-focus-within:opacity-0 pointer-coarse:opacity-0 [@media(hover:none)]:opacity-0"
      : "";
    const project = projects.find(
      (project) => project.id === (childThread?.projectId ?? node?.thread?.projectId),
    );
    const relationship =
      node?.thread?.lineage.sideChat === true && !isParent
        ? gt`Side chat`
        : relationshipLabel(edge, props.threadId, m);
    const hint = relationshipHint(
      edge,
      props.threadId,
      node?.thread?.lineage.sideChat === true && !isParent,
      m,
    );
    const isSideChat = node?.thread?.lineage.sideChat === true && !isParent;
    const openProps = soloMeta
      ? soloTrigger(threadId)
      : isSideChat || (isSubagent && !isParent)
        ? trigger((intent) => openSideThreadRow(threadId, intent))
        : { onClick: () => openThread(threadId) };
    const RelationshipPopup = agent ? ThreadHoverCardPopup : TooltipPopup;
    const relationshipTooltip = agent ? (
      <LineageSubagentTooltip
        childRef={scopeThreadRef(props.environmentId, threadId)}
        title={threadTitle}
        model={agent.model}
        providerInstanceId={agent.providerInstanceId}
        origin={agent.origin}
        modelSelection={agent.modelSelection}
        providers={providers}
        driver={providerDriver}
        elapsed={<AgentElapsed agent={agent} />}
        status={agent.status}
        result={agent.result}
        progress={agent.progress}
        parentThread={currentThread ?? undefined}
        childThread={childThread ?? undefined}
        parentProject={currentProject}
        childProject={project}
      />
    ) : (
      <LineageTooltipContent
        title={threadTitle}
        hint={
          <>
            <span className="block">{hint}</span>
            <span className="block">{threadRelationshipStatusLabel(rowStatus, m)}</span>
          </>
        }
      />
    );
    const relationshipSelection = node?.thread?.modelSelection ?? agent?.modelSelection;
    const savedModel = relationshipSelection?.model ?? agent?.model;
    const relationshipModel = provider
      ? (resolveSelectableModel(provider.driver, savedModel, provider.models) ?? savedModel)
      : savedModel;
    const relationshipEffort = relationshipModel
      ? formatSubagentEffort({
          modelSlug: relationshipModel,
          modelSelection: relationshipSelection,
          provider,
        })
      : null;
    const relationshipContent = (
      <>
        {providerDriver ? (
          <ProviderInstanceIcon
            driverKind={providerDriver}
            displayName={providerEntry?.displayName ?? provider?.displayName ?? providerDriver}
            accentColor={providerEntry?.accentColor}
            acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
            acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl ?? provider?.iconUrl}
            showBadge={
              providerEntry !== undefined && shouldShowInstanceBadge(providerEntry, providerEntries)
            }
            size="compact"
            iconClassName="size-4"
            className="z-auto"
          />
        ) : (
          <RelationshipIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className="min-w-0 flex-1 truncate text-label leading-4"
              dir={textDirection(threadTitle)}
            >
              {threadTitle}
            </span>
            {childFailed || running ? (
              <span className={`${THREAD_DETAILS_PANEL_META_CLASS} ${trailingVisibilityClass}`}>
                {childFailed ? (
                  <span className="text-destructive-foreground">
                    <T context="agent status">Failed</T>
                  </span>
                ) : (
                  <Spinner
                    size="xs"
                    tone="muted"
                    aria-label={gt({ context: "agent status" })`Running`}
                  />
                )}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-caption leading-4 text-muted-foreground">
            {childAgent ? null : <span className="shrink-0">{relationship}</span>}
            <SoloMetaParts
              model={relationshipModel ? lineageModelLabel(relationshipModel, providerEntry) : null}
              effort={relationshipEffort}
              speed={soloMeta ? modelSelectionSpeed(relationshipSelection) : null}
              compact
            />
            {childAgent && (!failed || soloNeedsInput || soloWorking || soloOutcome) ? (
              <span className={`${THREAD_DETAILS_PANEL_META_CLASS} ${trailingVisibilityClass}`}>
                {soloMeta && (soloNeedsInput || soloWorking || soloOutcome) ? (
                  <SoloStatusTime
                    time={soloTimeInput(soloMeta)}
                    status={
                      <SoloStatusWord status={soloMeta.status}>{soloStatusLabel}</SoloStatusWord>
                    }
                    section={profile ? null : duetRowSection(soloMeta)}
                  />
                ) : agent && deriveSubagentElapsedMs(agent, 0) !== null ? (
                  <AgentElapsed agent={agent} compact />
                ) : running ? null : (
                  threadRelationshipStatusLabel(rowStatus, m)
                )}
              </span>
            ) : null}
          </span>
        </span>
      </>
    );
    // A workflow pairs its menu row with a disclosure; other rows render directly.
    const relationshipLink = (
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              className={THREAD_LINEAGE_ROW_CLASS}
              aria-label={`${threadTitle} ${threadRelationshipStatusLabel(rowStatus, m)}`}
              {...openProps}
            />
          }
        >
          {relationshipContent}
        </TooltipTrigger>
        <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
      </Tooltip>
    );
    if (workflowGroup && agent) {
      return (
        <ThreadLineageWorkflowRow
          key={threadId}
          group={workflowGroup}
          providerInstanceId={agent.providerInstanceId}
          provider={provider}
          providers={providers}
          providerEntries={providerEntries}
          driver={providerDriver}
          onOpenThread={(memberThreadId, intent) =>
            openSideThreadRow(memberThreadId as ThreadId, intent)
          }
          onStop={canStopWorkflow ? () => void stopWorkflow(agent.id) : undefined}
          stopping={stoppingId === agent.id}
          stopDisabled={stoppingId !== null}
          header={relationshipLink}
        />
      );
    }
    return (
      <li key={threadId} className="group relative flex items-center">
        {isMergeTarget ? (
          <div className={THREAD_DETAILS_PANEL_ACTION_GROUP_CLASS}>
            <Tooltip>
              <TooltipTrigger
                delay={200}
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    className={THREAD_LINEAGE_ROW_CLASS}
                    aria-label={`${threadTitle} ${threadRelationshipStatusLabel(rowStatus, m)}`}
                    onClick={() => openThread(threadId)}
                  />
                }
              >
                {relationshipContent}
              </TooltipTrigger>
              <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="icon"
                    aria-label={
                      parentTitle
                        ? gt`Merge back to ${{ parentTitle }}`
                        : gt`Merge back to source conversation`
                    }
                    aria-disabled={!canMerge || busyAction !== null || undefined}
                    onClick={() => void merge()}
                  >
                    {busyAction === "merge" ? (
                      <Spinner size="xs" />
                    ) : (
                      <PullRequestGlyph.merged className="size-3" />
                    )}
                  </ThreadDetailsControl>
                }
              />
              <TooltipPopup side="left">
                {latestMergeBackRun === null
                  ? gt`Complete a run in this fork before merging it back`
                  : parentTitle
                    ? gt`Merge this conversation back into ${{ parentTitle }}`
                    : gt`Merge this conversation back into its source`}
              </TooltipPopup>
            </Tooltip>
            <span className="shrink-0 border border-transparent ps-1 pe-2.5 text-caption text-muted-foreground">
              {threadRelationshipStatusLabel(rowStatus, m)}
            </span>
          </div>
        ) : (
          relationshipLink
        )}
        {canStop && agent ? (
          <div className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="destructive"
                  aria-label={gt`Stop subagent ${{ threadTitle }}`}
                  disabled={stoppingId !== null}
                  onClick={() => void stopSubagent(threadId, agent)}
                />
              }
              label={
                <>
                  <T>Stop subagent</T>
                </>
              }
              side="left"
            >
              {stoppingId === threadId ? (
                <Spinner aria-hidden size="xs" />
              ) : (
                <SquareIcon aria-hidden className="size-3 fill-current" />
              )}
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </li>
    );
  };
  const renderLineageRow = (row: LineageRow) =>
    "remote" in row ? (
      <RemoteSubagentRow
        key={row.remote.id}
        agent={row.remote}
        parentRef={ref}
        // Its provider instance belongs to the environment it runs in.
        provider={providersByEnvironment
          .get(row.remote.remoteChild.environmentId)
          ?.find((entry) => entry.instanceId === row.remote.providerInstanceId)}
        anyInstanceBadge={hasInstanceBadge(providerEntries)}
        soloMeta={duetParent ? soloMetaByRowKey.get(lineageRowKey(row)) : undefined}
        sectioned={!profile}
      />
    ) : (
      renderRelationshipRow(row)
    );
  const previewSolos = profile
    ? duetSoloSections
        .filter(({ id }) => id !== "recently-finished")
        .flatMap(({ rows }) => rows)
        .slice(0, 3)
    : [];

  return (
    <TooltipProvider>
      {lineageVisible ? (
        <ThreadDetailsSection
          title={gt({ context: "thread details section: parent and child agents" })`Lineage`}
          variant={profile ? "profile" : "card"}
          flat={props.flat ?? false}
          summary={
            runningAgents > 0
              ? gt({ context: "running agents" })`${{ count: runningAgents }} running`
              : undefined
          }
          action={
            hasSubagents || canDetach || duetParent ? (
              <div className="flex items-center gap-0.5">
                {hasSubagents ? (
                  <SharedTooltipTrigger
                    render={
                      <ThreadDetailsControl
                        size="icon-xs"
                        variant="ghost"
                        part="icon"
                        data-lineage-subagents
                        aria-label={
                          subagentsOpen ? gt`Close right panel` : gt`Open subagents in panel`
                        }
                        aria-expanded={subagentsOpen}
                        onClick={onToggleSubagents}
                      />
                    }
                    label={subagentsOpen ? gt`Close right panel` : gt`Open subagents in panel`}
                    side="left"
                  >
                    <PanelRightIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                ) : null}
                {canDetach || duetParent ? (
                  <Menu>
                    <MenuTrigger
                      render={<ThreadDetailsControl part="icon" aria-label={gt`Lineage actions`} />}
                    >
                      <EllipsisIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {duetParent ? (
                        <MenuItem onClick={() => openSoloHistory(ref)}>
                          <HistoryIcon />
                          <MenuItemLabel>
                            <T>View Solo history</T>
                          </MenuItemLabel>
                        </MenuItem>
                      ) : null}
                      {canDetach ? (
                        <MenuItem disabled={busyAction !== null} onClick={() => void detach()}>
                          <UnplugIcon />
                          <MenuItemLabel>
                            <T>Disconnect agent session</T>
                          </MenuItemLabel>
                        </MenuItem>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            ) : undefined
          }
          data-thread-relationships-panel
        >
          {delegatedFrom === undefined ? null : (
            <ThreadLineageRowList hiddenCount={0} onShowMore={() => {}}>
              <DelegatedFromRow
                delegatedFrom={delegatedFrom}
                fallbackLabel={currentThread?.linkOrigin?.label}
                anyInstanceBadge={hasInstanceBadge(providerEntries)}
              />
            </ThreadLineageRowList>
          )}
          {groups
            .filter((group) => group.id !== "previous")
            .map((group) => (
              <ThreadLineageGroup key={`${scopedThreadKey(ref)}:${group.id}`} {...group}>
                {(visibleRows) => visibleRows.map((row) => renderLineageRow(row))}
              </ThreadLineageGroup>
            ))}
          {profile ? (
            previewSolos.length > 0 ? (
              <ThreadLineageRowList hiddenCount={0} onShowMore={() => {}}>
                {previewSolos.map(renderLineageRow)}
              </ThreadLineageRowList>
            ) : null
          ) : (
            duetSoloSections.map((section) =>
              section.id === "recently-finished" && duetId !== undefined ? (
                <DuetFinishedSection
                  key={`${scopedThreadKey(ref)}:${section.id}`}
                  duetKey={duetFinishedExpansionKey(ref.environmentId, duetId)}
                  rows={section.rows}
                  latestFinishedMs={
                    soloMetaByRowKey.get(lineageRowKey(section.rows[0]!))?.finishedAtMs ?? null
                  }
                  nowMs={nowMs}
                  renderRow={renderLineageRow}
                />
              ) : (
                <DuetSoloSection
                  key={`${scopedThreadKey(ref)}:${section.id}`}
                  label={section.label}
                  rows={section.rows}
                  capped={section.id === "working"}
                  renderRow={renderLineageRow}
                />
              ),
            )
          )}
          {scratchRows.length > 0 ? (
            <div className="not-first:mt-1.5">
              <div className="px-2 pb-0.5 pt-1 text-caption text-muted-foreground">
                {gt`Linked Scratch`}
              </div>
              <ThreadLineageRowList hiddenCount={0} onShowMore={() => {}}>
                {scratchRows.map((row) => (
                  <ScratchLineageRow
                    key={row.key}
                    row={row}
                    panelRef={ref}
                    anyInstanceBadge={hasInstanceBadge(providerEntries)}
                  />
                ))}
              </ThreadLineageRowList>
            </div>
          ) : null}
          {groups
            .filter((group) => group.id === "previous" && group.rows.length > 0)
            .map((group) => (
              <div key={`${scopedThreadKey(ref)}:${group.id}`} className="not-first:mt-1.5">
                <ThreadLineageGroup
                  {...group}
                  expanded={previousExpanded}
                  onExpandedChange={(open) => setExpandedPreviousKey(open ? threadScopeKey : null)}
                >
                  {(visibleRows) => visibleRows.map((row) => renderLineageRow(row))}
                </ThreadLineageGroup>
              </div>
            ))}
          {unlinkedRunningCount > 0 ? (
            <div className="flex items-center gap-2 px-2 py-1 text-caption text-muted-foreground">
              <Spinner size="xs" tone="muted" />
              {gt`${plural({ count: unlinkedRunningCount }, { one: gtPart`${{ count: unlinkedRunningCount }} running agent preparing threads`, other: gtPart`${{ count: unlinkedRunningCount }} running agents preparing threads` })}`}
            </div>
          ) : null}
        </ThreadDetailsSection>
      ) : null}
      {sideChatsVisible ? (
        <ThreadDetailsSection
          title={gt`Side chats`}
          variant={profile ? "profile" : "card"}
          flat={props.flat ?? false}
          summary={
            runningSideChats > 0
              ? gt({ context: "running side chats" })`${{ count: runningSideChats }} running`
              : undefined
          }
          data-thread-side-chats-panel
        >
          <ThreadLineageGroup
            key={`${scopedThreadKey(ref)}:side-chats`}
            label={null}
            rows={sideChats}
          >
            {(visibleRows) => visibleRows.map(renderRelationshipRow)}
          </ThreadLineageGroup>
        </ThreadDetailsSection>
      ) : null}
    </TooltipProvider>
  );
}

export function useDetailsSoloRows(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  captain?: Captain;
  unavailable: boolean;
  onOpened?: () => void;
}) {
  const lineage = useThreadLineage({
    environmentId: props.environmentId,
    threadId: props.threadId,
    ...(props.captain ? { profileCaptain: props.captain } : {}),
  });
  const solosStop = useSubagentStop(props.environmentId, true);
  const renderSolo = (row: CaptainTaskRow) => {
    const { key, target, thread, subagent, title, status } = row;
    const selection = thread?.modelSelection ?? subagent?.modelSelection;
    const providers =
      target === null || target.environmentId === lineage.ref.environmentId
        ? lineage.providers
        : lineage.providersByEnvironment.get(target.environmentId);
    const provider = providers?.find(
      ({ instanceId }) =>
        instanceId ===
        (selection?.instanceId ?? subagent?.providerInstanceId ?? thread?.providerInstanceId),
    );
    const savedModel = selection?.model ?? subagent?.model ?? null;
    const modelSlug =
      provider && savedModel
        ? (resolveSelectableModel(provider.driver, savedModel, provider.models) ?? savedModel)
        : savedModel;
    const effort =
      formatSubagentEffort({ modelSlug, modelSelection: selection, provider }) ??
      readSelectedEffortValue(selection);
    const local = target !== null && target.environmentId === lineage.ref.environmentId;
    const activityMs = status === "working" ? captainTaskActivityMs(row) : 0;
    const stopTarget = resolvePanelSubagentStopTarget({
      subagent: subagent ?? null,
      childThreadId: local ? target.threadId : null,
      childThread: local ? (thread?.source ?? null) : null,
      active: isActiveDuetSoloStatus(status),
      canOperate: solosStop.canOperate,
      canOperateWorkflow: solosStop.canOperateWorkflow,
    });
    return (
      <DuetDetailsSolo
        key={key}
        panelRef={lineage.ref}
        target={target}
        title={
          target?.threadId === title
            ? (lineage.resolvedThreadTitles[target.threadId] ?? title)
            : title
        }
        driver={provider?.driver ?? subagent?.driver}
        status={status}
        machineLabel={subagent?.remoteChild?.label}
        effort={effort}
        model={modelSlug ? soloModelLabel(modelSlug, provider) : null}
        tokens={duetSoloTokens({ thread, subagent })}
        startedAtMs={activityMs}
        minuteMs={lineage.nowMs}
        stop={
          stopTarget === null
            ? null
            : {
                stopping: solosStop.stoppingId === key,
                disabled: solosStop.stoppingId !== null,
                onStop: () => void solosStop.stop(key, stopTarget),
              }
        }
        unavailable={props.unavailable}
        onOpened={props.onOpened}
      />
    );
  };
  return { solos: lineage.solos, renderSolo };
}

export function ThreadDetailsDuetSolos(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  captain: Captain;
  unavailable: boolean;
  onOpenHistory: () => void;
}) {
  const gt = useGT();
  const { solos, renderSolo } = useDetailsSoloRows(props);
  const rows = solos?.visible ?? [];
  const workingSolos = solos?.working ?? 0;
  return (
    <ThreadDetailsSection
      title={gt`Solos`}
      flat
      data-duet-solos
      summary={
        workingSolos > 0
          ? gt`${plural({ count: workingSolos }, { one: gtPart`${{ count: workingSolos }} running`, other: gtPart`${{ count: workingSolos }} running` })}`
          : undefined
      }
    >
      {rows.length === 0 ? (
        <div className="flex items-center gap-3 px-2.5 pt-3 pb-2.5" data-duet-solos-empty>
          <SoloMoon
            driver={null}
            state={soloMoonState("ready")}
            disc
            size={32}
            className="size-8 opacity-70"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-meta [--text-meta--font-weight:500] text-foreground">{gt`No Solos running`}</span>
            <span className="text-caption leading-4 text-muted-foreground">
              {gt`Work ${{ name: props.captain.name }} hands off shows up here.`}
            </span>
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-1">{rows.map(renderSolo)}</div>
      )}
      <span aria-hidden className="mx-2.5 my-1 h-px bg-(--details-group-line,var(--border))" />
      <ThreadDetailsControl
        part="choice"
        tone="muted"
        disabled={props.unavailable}
        onClick={props.onOpenHistory}
      >
        <HistoryIcon aria-hidden className="size-4" />
        <span className="min-w-0 flex-1 truncate">
          {gt({ context: "Duet profile link to every Solo it delegated" })`History`}
        </span>
        {solos?.total ? (
          <span className="text-caption text-muted-foreground tabular-nums">{solos.total}</span>
        ) : null}
      </ThreadDetailsControl>
    </ThreadDetailsSection>
  );
}

export function DuetDetailsSolo({
  panelRef,
  target,
  title,
  driver,
  status,
  machineLabel,
  effort = null,
  model,
  tokens,
  startedAtMs,
  minuteMs,
  stop,
  unavailable,
  onOpened,
}: {
  onOpened?: (() => void) | undefined;
  panelRef: ScopedThreadRef;
  target: Pick<ScopedThreadRef, "environmentId" | "threadId"> | null;
  title: string;
  driver: OrchestrationV2Subagent["driver"] | undefined;
  status: CaptainTaskStatus;
  /** The Duet host's name for a remote Solo's machine, which this client may not reach. */
  machineLabel?: string | undefined;
  effort?: string | null;
  model: string | null;
  tokens: number | null;
  startedAtMs: number;
  minuteMs: number;
  stop: { stopping: boolean; disabled: boolean; onStop: () => void } | null;
  unavailable: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowAfter(soloWorkingDeadline(startedAtMs, minuteMs));
  const elapsed = formatSoloWorkingTime(startedAtMs, nowMs, m);
  const locale = useFormattingLocale();
  const remote = target !== null && target.environmentId !== panelRef.environmentId ? target : null;
  const { config, label: host } = useSoloHost(target?.environmentId ?? null, machineLabel);
  const effortLabel = effort ? `${m(msg("Reasoning effort"))} ${effort}` : null;
  const metadata = [model, effortLabel, host].filter(Boolean).join(", ");
  const linked = useLinkedThreadOpener(
    panelRef,
    remote === null ? undefined : { ...remote, label: host ?? remote.environmentId },
    title,
    { offerLinkedPanel: true },
  );
  const open = useDuetThreadTrigger(
    panelRef,
    remote === null ? (target?.threadId ?? null) : null,
    remote === null ? undefined : linked,
    onOpened,
  );
  const label = status === "unknown" ? gt`Loading Solo` : soloStatusLabel(status, m);
  // Hover or keyboard focus swaps the status for the stop square.
  const swap = stop !== null && !stop.stopping;
  const disabled = unavailable || target === null || (remote !== null && linked === null);
  const control = (
    <ThreadDetailsControl
      multiline
      data-duet-solo={isActiveDuetSoloStatus(status) ? "live" : "finished"}
      aria-label={[gt`${{ title }}, ${{ status: label }}. Open Solo`, metadata]
        .filter(Boolean)
        .join(", ")}
      disabled={disabled}
      data-duet-solo-status={status}
      className="min-h-14 sm:min-h-14"
      {...open}
    >
      <SoloMoon
        driver={driver ?? null}
        state={soloMoonState(status)}
        disc
        size={34}
        className="me-0.5 size-[34px]"
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="flex-1 truncate text-meta leading-5 [--text-meta--font-weight:500] text-strong-foreground">
            {title}
          </span>
          {status === "unknown" ? null : (
            <span
              className={cn(
                "max-w-1/2 shrink-0 truncate text-caption leading-5 [--text-caption--font-weight:500] tabular-nums",
                stop?.stopping ? "text-muted-foreground" : soloStatusTextClass(status),
                swap && "group-hover/solo:invisible group-has-focus-visible/solo:invisible",
              )}
              data-duet-solo-status-text
            >
              {stop?.stopping ? gt`Stopping…` : elapsed === null ? label : `${label} ${elapsed}`}
            </span>
          )}
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-caption leading-4 text-muted-foreground",
            swap && "group-hover/solo:pe-9 group-has-focus-visible/solo:pe-9",
          )}
        >
          {onOpened && !disabled ? (
            <span className="shrink-0 text-primary">
              <T>Open Solo</T>
            </span>
          ) : null}
          <SoloMetaParts model={model} effort={effort} speed={null} showEffortIcon />
          {status !== "unknown" && tokens !== null ? (
            <span
              className={cn(
                "ms-auto truncate tabular-nums",
                swap && "group-hover/solo:hidden group-has-focus-visible/solo:hidden",
              )}
            >
              {gt`${{ tokens: formatContextWindowTokens(tokens, locale) }} tokens`}
            </span>
          ) : null}
          {host ? (
            <span className="ms-auto flex shrink-0">
              <SoloHostIcon config={config} label={host} />
            </span>
          ) : null}
        </span>
      </span>
    </ThreadDetailsControl>
  );
  return (
    <div className="group/solo relative" data-duet-solo-row>
      <SharedTooltipTrigger
        label={metadata}
        disabled={!metadata}
        side="left"
        render={
          disabled && host ? (
            <div tabIndex={0} aria-label={metadata}>
              {control}
            </div>
          ) : (
            control
          )
        }
      />
      {swap ? (
        <span className="invisible absolute inset-y-0 end-2.5 flex items-center group-hover/solo:visible group-has-focus-visible/solo:visible">
          <ThreadDetailsStopButton
            label={gt`Stop Solo ${{ threadTitle: title }}`}
            tooltip={gt`Stop Solo`}
            disabled={stop.disabled}
            onStop={stop.onStop}
          />
        </span>
      ) : null}
    </div>
  );
}
