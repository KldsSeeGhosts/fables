import type { OrchestrationV2Subagent } from "@t3tools/contracts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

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
    const header = `taskId ${id} [${task?.status ?? "terminal"}]${thread}${title}\n`;
    if (task === undefined) {
      const body = "Task record unavailable.";
      return { index, header, body, fallback: body, extraBytes: 0, inline: true };
    }
    if (!task.result) {
      const body = "Result unavailable. Check task_status.";
      return { index, header, body, fallback: body, extraBytes: 0, inline: true };
    }
    const resultBytes = Buffer.byteLength(task.result);
    const fallback = `Result omitted (${resultBytes} bytes). Read full result with task_status(taskId: "${id}").`;
    const extraBytes = resultBytes - Buffer.byteLength(fallback);
    return {
      index,
      header,
      body: task.result,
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
    remaining -= Buffer.byteLength(report.header) + Buffer.byteLength(baseline);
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
  return reports
    .map((report) => report.header + (report.inline ? report.body : report.fallback))
    .join("\n\n");
}
