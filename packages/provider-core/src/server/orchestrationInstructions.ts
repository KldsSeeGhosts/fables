import type { ProviderInteractionMode } from "@t3tools/contracts";
import type { McpToolExposureMode } from "./mcpSession.ts";

// In the evals only an OpenAI model (GPT-6 Luna) edited files when asked to restyle T3 Code, so
// only Codex carries this line.
const THEME_ROUTING = `- Asked by name to restyle T3 Code: t3_theme_read then t3_theme_set on the running app. For explicit source work or project styles, edit files.
`;

export const T3_CODE_VISUAL_INSTRUCTIONS = `### Visuals and preview

- Show requested visuals inline. Chart trends/comparisons. Give html_preview HTML or an absolute HTML path. Fix and re-preview issues. Before replying, only successful html_render in this thread delivers it. Files, previews and child renders never count. Report unresolved failures. Never start a server for visuals.
- Despite project styles, keep page and wrappers transparent, inherit text color, use var(--card) for cards. Auto-fit tall reports, never clip to height hints.
- Explicit export: file and path instead unless also requested inline. Default to PNG for external image use. Page tools only for requested writes, never delivery.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Never repeat preview calls from earlier turns. A follow-up edit alone grants no browser permission. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`;

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const t3CodeOrchestrationSections = (
  nativeSubagents = true,
  { themeRouting = false }: { readonly themeRouting?: boolean } = {},
): ReadonlyArray<string> => [
  `## T3 Code orchestration

Ordinary coding tasks need no T3 tools.

- ${
    nativeSubagents
      ? `Use native subagents for your provider, a model the native tool offers and no extra settings (Claude Agent run_in_background:false, Codex spawn_agent then wait). Use \`delegate_task\` for other providers (even native types), user-requested settings, overflow beyond native slots, separate checkout (isolation:"worktree"), explicit delegate_task or background agents (never background Agent).`
      : `Use \`delegate_task\` for all subagents, even same provider/model. Separate checkout: isolation:"worktree".`
  } Workflow only when asked.
- Call orchestrator_capabilities once per thread before first delegate_task. Repeat only after errors or user-named provider changes. Settings: target.options. Report unavailable providers/models. Never switch unasked or substitute native tools, Workflow or CLIs. Never create child checkouts via shell or task.
- Each delegate review/recheck needs fresh delegate_task (brief, findings, objections), never t3_thread_send. Fix small findings yourself without delegating.
- Follow each running delegate's \`next\`. Never poll delegates (task_status, sleep, watchers, Monitor, ScheduleWakeup). Use task_cancel for replaced/unneeded runs, never t3_thread_interrupt on childThreadId. If told fewer/no delegates, cancel extras without replacement.
- Children and subagents work alone unless explicitly tasked to delegate.`,
  `- t3_thread_launch/create_threads only when users request new threads (never implied by subagent, delegate or parallel). Exception: Chorus must t3_thread_launch with scratch:true for requested linked-machine work with neither project owner nor applicable Solo.
- Worktree threads require workspaceStrategy. Honor requested base. Otherwise use local base for dependencies/unpublished commits, default remote/branch with startFromOrigin:true for independent work (local default without remote). Shell worktrees don't bind threads. No checkout setup in prompts. Without workspaceStrategy: project root, never your worktree, unless scratch:true.
- Read supplied thread IDs with t3_thread_read before answering. Settle any thread including this one via t3_thread_organize. Cite threads by verbatim link only, never title or ID.
- Remote: t3_environment_links, then use its environmentId and remote threadId in T3 calls. Continue there via t3_thread_handoff, never delegation. Unlinked: t3_environment_link with hint from user's words, never pairing codes in chat.
- Secrets only the user can supply (login, token, PIN, pairing code, sudo password): request_secret, never chat or handoff. Never request existing access. If \`sudo -n <cmd>\` needs a password, request delivery:"file" then \`sudo -S -p '' <cmd> < "$file"\`. Password uses stdin. Pass other input by file argument.
- Schedule only: schedule_task without executing. Add/change T3 agent MCP servers via t3_mcp_server_update, never settings.json.
${themeRouting ? THEME_ROUTING : ""}- T3 tools can load late. Try by name once before declaring absence.`,
  T3_CODE_VISUAL_INSTRUCTIONS,
];

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `

${t3CodeOrchestrationSections().join("\n\n")}
`;

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## T3 Code browser

Requested browser work: use shared preview_status first, preview_open if no automatable tab. Prefer snapshot locators over coordinates. Quote the error and switch browsers only for absent tools, preview_open unsupported, user request or two preview failures on one step.
`;

const T3_CODE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

const deviceToolInstructions = (loadTools: string) => `## T3 Code devices

Use the visible Device panel for local and SSH iOS Simulators/Android Emulators.${loadTools}
1. device_list unless you have hostId and deviceId. Report unavailable platforms.
2. device_open with both IDs returns a bound agent-device command (reopen if lost). Use it for every launch/relaunch, deep link, tap, text entry, alert, setting, screenshot and recording. Before snapshots, screenshots or input: \`open <app>\`. Options: \`help <command>\`.
3. View via device_screenshot.

Never substitute ssh, xcrun simctl, idb, adb or wrappers. ssh/simctl/adb allowed for builds, installs, code sync, Metro, port forwarding, logs, project test runners and operations agent-device lacks (simctl addmedia, keychain add-root-cert).
Override docs, memory and delegated recipes. Only explicit user requests authorize alternatives, skipping tools or reusing/closing another session. Honor them.
Rejected/stale selectors or inputs: recheck and retry another bound approach without asking. Two delivered inputs without effect: report and continue other checks. Other errors: quote, follow advice once, then report and stop if unresolved unless explicitly asked for another route.
For device delegation, pass both IDs and require device_open, never ssh/simctl steps for device control.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${T3_CODE_DEVICE_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\`.`,
);

const T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS =
  "Deferred T3 tools: only core orchestration, `tool_search` and `tool_call` are direct. For any undeclared T3 tool (including `delegate_task`), get its schema via `tool_search`, then run `tool_call({ name, arguments })`.";

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the T3 tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`. On Windows, run \`T3_ACP_MCP_CALL\` instead and pipe the JSON to stdin, as in PowerShell \`'{}' | & $env:T3_ACP_MCP_CALL orchestrator_capabilities -\`, writing non-ASCII characters as \`\\uXXXX\` escapes.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Default

Act on reasonable assumptions. Ask briefly only if a missing user decision materially affects the result. Continue until T3 Code changes mode.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Plan

Read-only until T3 Code changes mode. Resolve discoverable facts before asking. Once decisions are complete, return a concrete implementation plan. Never edit or implement in this mode.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
}

/** ACP lacks system/developer fields; inject context on first prompt and tool/mode changes. */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  const previous = input.previousState;
  const includeMode =
    previous === undefined || previous.interactionMode !== input.state.interactionMode;
  const includeOrchestration = input.state.hasT3Mcp && previous?.hasT3Mcp !== true;
  const includeBrowser =
    input.state.hasT3Mcp &&
    input.state.hasBrowserTools &&
    !(previous?.hasT3Mcp === true && previous.hasBrowserTools);
  const includeDevice =
    input.state.hasT3Mcp &&
    input.state.hasDeviceTools &&
    !(previous?.hasT3Mcp === true && previous.hasDeviceTools);
  const includeDeferredProxy =
    input.state.hasT3Mcp &&
    input.state.toolExposure === "deferred-proxy" &&
    !(previous?.hasT3Mcp === true && previous.toolExposure === "deferred-proxy");
  const instructions = [
    ...(includeMode
      ? [
          input.state.interactionMode === "plan"
            ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
            : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
        ]
      : []),
    ...(includeBrowser ? [T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()] : []),
    ...(includeDevice ? [T3_CODE_DEVICE_TOOL_INSTRUCTIONS] : []),
    ...(includeOrchestration ? [T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim()] : []),
    ...(includeDeferredProxy ? [T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS] : []),
    ...(includeOrchestration ? [T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS] : []),
  ];
  if (instructions.length === 0) return input.prompt;
  return `<t3_code_instructions>\n${instructions.join("\n\n")}\n</t3_code_instructions>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

const orchestrationInstructions = (hasDeviceTools: boolean, hasBrowserTools: boolean) =>
  T3_CODE_ORCHESTRATION_INSTRUCTIONS +
  (hasBrowserTools ? `\n${T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()}\n` : "") +
  (hasDeviceTools ? `\n${T3_CODE_DEVICE_TOOL_INSTRUCTIONS}\n` : "");

function prependT3OrchestrationInstructions(prompt: string, instructions: string): string {
  return `<t3_code_orchestration_instructions>${instructions.trim()}</t3_code_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function t3OrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
  readonly browserInstructionsDelivered: boolean;
  /** Guidance for this provider's own tools, sent until `providerInstructionsDelivered`. */
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
}): string {
  if (!input.hasT3Mcp) return input.prompt;
  const instructions = [
    ...(input.orchestrationDelivered
      ? [
          input.hasBrowserTools && !input.browserInstructionsDelivered
            ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS
            : undefined,
          input.hasDeviceTools && !input.deviceInstructionsDelivered
            ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
            : undefined,
        ]
      : [orchestrationInstructions(input.hasDeviceTools, input.hasBrowserTools)]),
    input.providerInstructionsDelivered === true ? undefined : input.providerInstructions,
  ].flatMap((part) => (part === undefined ? [] : [part.trim()]));
  return instructions.length === 0
    ? input.prompt
    : prependT3OrchestrationInstructions(input.prompt, instructions.join("\n\n"));
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
): string | undefined {
  return hasT3Mcp ? orchestrationInstructions(hasDeviceTools, hasBrowserTools) : undefined;
}
