import type { OrchestrationV2Subagent } from "@t3tools/contracts";

/**
 * Keep delegated completion wakes compact in `role: "user"` history, which providers like Codex
 * preserve across compaction. Short outcomes inline whole; larger reports point to durable
 * `task_status` retrieval so full tool outputs compact away after the wake turn.
 */
export const DELEGATED_RESULT_INLINE_BYTES = 1_024;

const APPROVAL_OR_BLOCKER_SIGNAL =
  /\b(?:approv(?:al|e|ed|ing)|block(?:ed|er|ing)?|permission|confirm(?:ation|ed|ing)?|go[\s-]?ahead|sign[\s-]?off|authoriz(?:e|ation)|consent|waiting\s+(?:for|on)\s+(?:your|user)|awaiting\s+(?:your|user|approval|confirmation|input|decision)|need(?:s|ed)?\s+(?:your|user)\s+(?:input|decision|approval|confirmation|go[\s-]?ahead))\b/i;
const QUESTION_SIGNAL = /\?|\bquestion(?:s)?\b/i;
const FAILURE_SIGNAL = /\b(?:fail(?:ed|ure|ing)?|error|denied|roll\s?back|revert)\b/i;

function omittedAttentionCue(status: string | undefined, result: string): string {
  const flags: Array<string> = [];
  if (status === "failed" || FAILURE_SIGNAL.test(result)) flags.push("failure");
  if (APPROVAL_OR_BLOCKER_SIGNAL.test(result)) flags.push("approval/blocker");
  if (QUESTION_SIGNAL.test(result)) flags.push("question");
  return flags.length === 0 ? "" : `; flags ${flags.join(", ")}`;
}

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "title" | "childThreadId" | "status" | "result">
  >,
): string {
  const byId = new Map<string, (typeof tasks)[number]>(tasks.map((task) => [task.id, task]));
  const reports = [...new Set(taskIds)].map((id, index) => {
    const task = byId.get(id);
    // Initial local IDs encode the same command twice. A follow-up has a new task ID
    // but still needs the original thread to identify the work it continues.
    const child = task?.childThreadId;
    const sameCommand =
      id.startsWith("node:delegated-task:") && child === id.replace(/^node:/, "thread:");
    const thread = child == null || sameCommand ? "" : ` childThreadId=${child}`;
    const title = task?.title ? ` ${task.title}` : "";
    const header = `[${task?.status ?? "terminal"}]${thread}${title}\n`;
    const identifier = `taskId ${id} `;
    if (task === undefined) {
      const body = identifier + header + "Task record unavailable.";
      return { index, body, fallback: body, extraBytes: 0, inline: true };
    }
    if (!task.result) {
      const body = identifier + header + "Result unavailable. Check task_status.";
      return { index, body, fallback: body, extraBytes: 0, inline: true };
    }
    const resultBytes = Buffer.byteLength(task.result);
    const cue = omittedAttentionCue(task.status, task.result);
    const body = identifier + header + task.result;
    const fallback = `${header}Result omitted (${resultBytes} bytes${cue}). Read full result with task_status(taskId: "${id}").`;
    const extraBytes = Buffer.byteLength(body) - Buffer.byteLength(fallback);
    return {
      index,
      body,
      fallback,
      extraBytes,
      inline: extraBytes <= 0,
    };
  });

  // Reserve every header and pointer first, then inline complete reports shortest-first
  // so short replies survive large siblings and overflowing reports are never duplicated on task_status.
  let remaining = DELEGATED_RESULT_INLINE_BYTES;
  for (const [position, report] of reports.entries()) {
    const baseline = report.inline ? report.body : report.fallback;
    remaining -= Buffer.byteLength(baseline);
    if (position > 0) remaining -= 2;
  }
  const candidates = reports
    .filter((report) => !report.inline)
    .toSorted((a, b) => a.extraBytes - b.extraBytes || a.index - b.index);
  for (const report of candidates) {
    if (report.extraBytes > remaining) break;
    report.inline = true;
    remaining -= report.extraBytes;
  }
  return reports.map((report) => (report.inline ? report.body : report.fallback)).join("\n\n");
}
