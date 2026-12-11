import { isOrchestrationV2WorkActive, type RunId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  resolveT3McpToolDefinition,
  resolveT3McpToolId,
} from "@t3tools/shared/t3McpToolPresentation";
import {
  classifyToolActivity,
  collectToolFilePaths,
  deriveToolActivityPresentation,
  dynamicToolSurface,
  searchToolLabelParts,
} from "@t3tools/shared/toolActivity";
import { Atom } from "effect/reactivity";
import { msg, plural, part, type Msg } from "gt-i18n";

import { commandDisplayText } from "../work-log/commandLabel.ts";
import { t3ToolSentence } from "../work-log/t3ToolSentences.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThread, EnvironmentThreadStructure, ThreadStructure } from "./models.ts";

interface DuetStatusTurnItem {
  readonly type: string;
  readonly title?: string | null;
  readonly input?: unknown;
  readonly toolName?: string | null;
  readonly toolSurface?: string | undefined;
  readonly origin?: string;
  readonly fileName?: string;
  readonly pattern?: string | undefined;
  readonly patterns?: ReadonlyArray<string> | undefined;
}

function shortText(text: string | null | undefined, limit = 64): string | undefined {
  const line = text?.trim().replace(/\s+/gu, " ");
  if (!line) return undefined;
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

function basename(path: string | undefined): string | undefined {
  return shortText(path?.split(/[\\/]/u).filter(Boolean).at(-1));
}

function toolInput(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function toolText(value: unknown): string | undefined {
  return typeof value === "string" ? shortText(value) : undefined;
}

function commandLabel(command: string | undefined): string | Msg {
  const preview = command === undefined ? undefined : shortText(commandDisplayText(command), 42);
  return preview ? msg`Running ${{ command: preview }}` : msg("Running a command");
}

function searchLabel(query: string | undefined, web: boolean): string | Msg {
  const preview = shortText(query);
  if (preview) return msg`Searching for "${{ query: preview }}"`;
  return web ? msg("Searching the web") : msg("Searching the codebase");
}

function dynamicToolStatus(item: DuetStatusTurnItem): string | Msg {
  const definition = resolveT3McpToolDefinition(item.toolName, item.input);
  if (definition?.summaryAction === "delegate") {
    const title = toolText(toolInput(item.input).title);
    return title ? msg`Delegating "${{ title }}"` : msg("Delegating a task");
  }
  const sentence = definition && t3ToolSentence(definition.labels);
  if (sentence) return sentence.detail({ status: "inProgress" });

  const data = { toolName: item.toolName, rawInput: item.input };
  const action = classifyToolActivity({
    itemType: item.type,
    title: item.title ?? undefined,
    data,
  });
  const paths = collectToolFilePaths(data);
  const file = basename(paths[0]);
  switch (action) {
    case "command":
      return commandLabel(
        deriveToolActivityPresentation({ itemType: "dynamic_tool_call", title: item.title, data })
          .detail,
      );
    case "read":
      return file
        ? msg`Reading ${{ file }}`
        : paths.length > 1
          ? msg("Reading files")
          : msg("Reading a file");
    case "file_change":
      return file ? msg`Editing ${{ file }}` : msg("Editing files");
    case "search": {
      const { query, glob } = searchToolLabelParts(data);
      return searchLabel(query ?? glob, false);
    }
    case "other":
      if (
        item.toolSurface === "browser" ||
        item.toolSurface === "computer" ||
        dynamicToolSurface(item.toolName, item.input) === "computer"
      ) {
        return msg("Browsing");
      }
      if (file && /^(?:edit|write|multiedit|apply_patch)$/iu.test(item.toolName ?? "")) {
        return msg`Editing ${{ file }}`;
      }
      const tool = shortText(item.title) ?? shortText(item.toolName);
      return tool ? msg`Using ${{ tool }}` : msg("Thinking");
  }
}

function turnItemStatus(item: DuetStatusTurnItem): string | Msg {
  switch (item.type) {
    case "assistant_message":
      return msg("Writing a response");
    case "file_change": {
      const file = basename(item.fileName);
      return file ? msg`Editing ${{ file }}` : msg("Editing files");
    }
    case "command_execution":
      return commandLabel(typeof item.input === "string" ? item.input : undefined);
    case "file_search":
      return searchLabel(item.pattern, false);
    case "web_search":
      return searchLabel(item.patterns?.[0], true);
    case "subagent": {
      const title = shortText(item.title);
      return title ? msg`Delegating "${{ title }}"` : msg("Delegating a task");
    }
    case "compaction":
      return msg("Compacting context");
    case "dynamic_tool":
      return dynamicToolStatus(item);
    default:
      return msg("Thinking");
  }
}

export interface DuetActivity {
  readonly runtimePhase: string | null;
  readonly activeTurnItem: DuetStatusTurnItem | null;
  readonly activeChildren: number;
  readonly backgroundTasks: ReadonlyArray<{
    readonly kind: string;
    readonly command?: string | undefined;
  }>;
  readonly pendingApproval?: { readonly kind?: string | undefined } | null;
  readonly pendingQuestion?: boolean;
  readonly waitingOnSolo?: { readonly title: string | null } | null;
  readonly reasoningHeading?: string | null;
}

export function duetActivityMessage(input: DuetActivity): string | Msg {
  if (input.pendingApproval) {
    switch (input.pendingApproval.kind) {
      case "command":
        return msg("Needs your approval to run a command");
      case "file-read":
        return msg("Needs your approval to read files");
      case "file-change":
        return msg("Needs your approval to edit files");
      case "dynamic_tool_call":
        return msg("Needs your approval to use a tool");
      default:
        return msg("Needs your approval to continue");
    }
  }
  if (input.pendingQuestion) return msg("Has a question for you");
  if (input.waitingOnSolo) {
    const title = shortText(input.waitingOnSolo.title);
    return title ? msg`Waiting on "${{ title }}"` : msg("Waiting on a Solo");
  }
  if (input.activeTurnItem !== null && input.activeTurnItem.type !== "reasoning") {
    return turnItemStatus(input.activeTurnItem);
  }
  if (input.reasoningHeading) return input.reasoningHeading;
  if (input.activeChildren === 1) return msg("Delegating a task");
  if (input.activeChildren > 1) {
    return msg`${plural({ count: input.activeChildren }, { one: part`Working on ${{ count: input.activeChildren }} task`, other: part`Working on ${{ count: input.activeChildren }} tasks` })}`;
  }

  const backgroundTask = input.backgroundTasks[0];
  if (backgroundTask?.kind === "subagent") return msg("Delegating a task");
  if (backgroundTask?.kind === "command" || backgroundTask?.kind === "monitor") {
    return commandLabel(backgroundTask.command);
  }

  if (input.runtimePhase === "queued") return msg("Queued");
  if (input.runtimePhase === "starting" || input.runtimePhase === "preparing")
    return msg("Starting");
  return msg("Thinking");
}

const TOOL_ITEM_TYPES = new Set([
  "command_execution",
  "compaction",
  "dynamic_tool",
  "file_change",
  "file_search",
  "subagent",
  "web_search",
]);

export function selectDuetActivity(
  projection: ThreadStructure | null,
  input: {
    readonly runId: RunId | null;
    readonly blockedOnThreadWait?: boolean | undefined;
    readonly hasPendingApprovals: boolean;
    readonly hasPendingUserInput: boolean;
    readonly pendingRequestId?: string | null | undefined;
    readonly pendingChildRequest?: "approval" | "user_input" | null | undefined;
    readonly backgroundTasks: ReadonlyArray<{
      readonly kind: string;
      readonly childThreadId?: string | undefined;
      readonly description?: string | undefined;
    }>;
  },
) {
  const localItems = projection?.turnItems ?? [];
  const pending = projection?.runtimeRequests.find(
    (request) =>
      request.status === "pending" &&
      (input.pendingRequestId == null
        ? request.kind !== "auth_refresh"
        : request.id === input.pendingRequestId),
  );
  const pendingApproval =
    input.hasPendingApprovals || input.pendingChildRequest === "approval"
      ? { kind: pending?.kind }
      : null;

  const isActive = (item: (typeof localItems)[number]) =>
    (input.runId === null || item.runId === input.runId) &&
    isOrchestrationV2WorkActive(item.status);
  const activeTool = localItems.findLast(
    (item) =>
      isActive(item) &&
      TOOL_ITEM_TYPES.has(item.type) &&
      (item.type !== "subagent" || item.origin !== "app_owned"),
  );
  let waitingOnSolo: DuetActivity["waitingOnSolo"] = null;
  if (input.blockedOnThreadWait) {
    const wait = localItems.findLast((item) => {
      if (item.type !== "dynamic_tool" || !isActive(item)) return false;
      const tool = resolveT3McpToolId(item.toolName);
      return (
        tool === "t3_thread_wait" ||
        (tool === "delegate_task" && toolInput(item.input).mode === "wait")
      );
    });
    const args = wait?.type === "dynamic_tool" ? toolInput(wait.input) : {};
    const target = args.threadId;
    const solo =
      typeof target === "string"
        ? projection?.subagents.findLast(
            (child) => child.childThreadId === target || child.remoteChild?.threadId === target,
          )
        : undefined;
    const backgroundSolo =
      typeof target === "string"
        ? input.backgroundTasks.find(
            (task) => task.kind === "subagent" && task.childThreadId === target,
          )
        : undefined;
    const title =
      toolText(args.title) ??
      solo?.title ??
      solo?.remoteChild?.title ??
      backgroundSolo?.description;
    if (title || solo || backgroundSolo || args.mode === "wait" || wait === undefined) {
      waitingOnSolo = { title: title ?? null };
    }
  }

  return {
    pendingApproval,
    pendingQuestion: input.hasPendingUserInput || input.pendingChildRequest === "user_input",
    waitingOnSolo,
    activeTurnItem:
      activeTool ??
      localItems.findLast((item) => item.type === "assistant_message" && isActive(item)) ??
      null,
  };
}

export function duetReasoningHeading(text: string, streaming: boolean): string | null {
  // A closed bold heading or a newline after an ATX heading cannot grow with the next chunk.
  const lines = text.slice(-8192).split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]?.trim() ?? "";
    const bold = /^(\*\*|__)(.+?)\1$/u.exec(line);
    const atx = !streaming || index < lines.length - 1 ? /^#{1,6}\s+(.+?)\s*#*$/u.exec(line) : null;
    const heading = (bold?.[2] ?? atx?.[1])
      ?.replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
      .replace(/[`*_]/gu, "");
    const preview = shortText(heading);
    if (preview) return preview;
  }
  return null;
}

export function createDuetReasoningHeadingAtom(input: {
  readonly threadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThread | null>;
  readonly quietThreadAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStructure | null>;
}) {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.family((runId: RunId) => {
      const reasoningIndexes = Atom.make((get) => {
        const items = get(input.quietThreadAtom(ref))?.projection.turnItems ?? [];
        return items
          .flatMap((item, index) =>
            item.type === "reasoning" && item.runId === runId ? [index] : [],
          )
          .reverse();
      });
      return Atom.make((get) => {
        const indexes = get(reasoningIndexes);
        if (indexes.length === 0) return null;
        const items = get(input.threadAtom(ref))?.projection.turnItems ?? [];
        for (const index of indexes) {
          const item = items[index];
          if (item?.type !== "reasoning" || item.runId !== runId) continue;
          const heading = duetReasoningHeading(item.text, item.streaming);
          if (heading !== null) return heading;
        }
        return null;
      }).pipe(Atom.setIdleTTL(0));
    });
  });
  return (ref: ScopedThreadRef, runId: RunId) => family(threadKey(ref))(runId);
}
