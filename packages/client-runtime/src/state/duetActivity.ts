import { msg, plural, part, type Msg } from "gt-i18n";
import {
  classifyToolActivity,
  collectToolFilePaths,
  dynamicToolSurface,
} from "@t3tools/shared/toolActivity";

interface DuetStatusTurnItem {
  readonly type: string;
  readonly title?: string | null;
  readonly input?: unknown;
  readonly toolName?: string | null;
  readonly toolSurface?: string | undefined;
  readonly requestKind?: string | null | undefined;
}

function readStatus(item: DuetStatusTurnItem): string {
  const paths = collectToolFilePaths({ rawInput: item.input, input: item.input });
  return paths.length > 1 ? msg("Reading files") : msg("Reading a file");
}

function dynamicToolStatus(item: DuetStatusTurnItem): string {
  if (
    item.toolSurface === "browser" ||
    item.toolSurface === "computer" ||
    dynamicToolSurface(item.toolName, item.input) === "computer"
  ) {
    return msg("Browsing");
  }
  const action = classifyToolActivity({
    itemType: item.type,
    requestKind: item.requestKind,
    title: item.title ?? undefined,
    data: {
      toolName: item.toolName ?? undefined,
      rawInput: item.input,
      input: item.input,
    },
  });
  switch (action) {
    case "command":
      return msg("Running a command");
    case "read":
      return readStatus(item);
    case "file_change":
      return msg("Editing files");
    case "search":
      return msg("Searching the codebase");
    case "other":
      return msg("Thinking");
  }
}

function turnItemStatus(item: DuetStatusTurnItem): string {
  switch (item.type) {
    case "assistant_message":
      return msg("Writing a response");
    case "file_change":
      return msg("Editing files");
    case "command_execution":
      return msg("Running a command");
    case "file_search":
      return msg("Searching the codebase");
    case "web_search":
      return msg("Searching the web");
    case "subagent":
      return msg("Delegating a task");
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
  readonly backgroundTasks: ReadonlyArray<{ readonly kind: string }>;
}

export function duetActivityMessage(input: DuetActivity): string | Msg {
  if (input.activeChildren === 1) return msg("Delegating a task");
  if (input.activeChildren > 1) {
    return msg`${plural({ count: input.activeChildren }, { one: part`Working on ${{ count: input.activeChildren }} task`, other: part`Working on ${{ count: input.activeChildren }} tasks` })}`;
  }
  if (input.activeTurnItem !== null) return turnItemStatus(input.activeTurnItem);

  const backgroundTask = input.backgroundTasks[0];
  if (backgroundTask?.kind === "subagent") return msg("Delegating a task");
  if (backgroundTask?.kind === "command" || backgroundTask?.kind === "monitor") {
    return msg("Running a command");
  }

  if (input.runtimePhase === "queued") return msg("Queued");
  if (input.runtimePhase === "starting" || input.runtimePhase === "preparing")
    return msg("Starting");
  return msg("Thinking");
}
