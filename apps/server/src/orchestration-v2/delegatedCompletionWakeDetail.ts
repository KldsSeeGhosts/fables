import type { OrchestrationV2Subagent } from "@t3tools/contracts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "title" | "childThreadId" | "status" | "result">
  >,
): string {
  const byId = new Map<string, (typeof tasks)[number]>(tasks.map((task) => [task.id, task]));
  const reports = [...new Set(taskIds)].map((id) => {
    const task = byId.get(id);
    // Initial local IDs encode the same command twice. A follow-up has a new task ID
    // but still needs the original thread to identify the work it continues.
    const child = task?.childThreadId;
    const sameCommand =
      id.startsWith("node:delegated-task:") && child === id.replace(/^node:/, "thread:");
    const thread = child == null || sameCommand ? "" : ` childThreadId=${child}`;
    const title = task?.title ? ` ${task.title}` : "";
    const header = `taskId ${id} [${task?.status ?? "terminal"}]${thread}${title}\n`;
    const result =
      task === undefined
        ? "Task record unavailable."
        : task.result || "Result unavailable. Check task_status.";
    return { header, result, bytes: Buffer.byteLength(result) };
  });

  // Reserve every reference first. Give short answers their full size before
  // dividing the rest among large reports, independent of completion order.
  let remaining = DELEGATED_RESULT_INLINE_BYTES;
  for (const { header } of reports) remaining -= Buffer.byteLength(header) + 2;
  let share = 0;
  for (const [index, report] of reports.toSorted((a, b) => a.bytes - b.bytes).entries()) {
    share = Math.floor(remaining / (reports.length - index));
    if (report.bytes > share) break;
    remaining -= report.bytes;
  }
  return reports
    .map(
      ({ header, result, bytes }) =>
        header + (bytes <= share ? result : reportExcerpt(result, share)),
    )
    .join("\n\n");
}

function reportExcerpt(result: string, available: number) {
  const gap = "\n[… omitted, full result via task_status]\n";
  const side = Math.floor((Math.min(available, 2_400) - Buffer.byteLength(gap)) / 2);
  if (side <= 0) return "See task_status.";
  const bytes = Buffer.from(result);
  let end = side;
  let start = bytes.length - side;
  // Move each cut past any UTF-8 continuation bytes.
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  while ((bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.toString("utf8", 0, end) + gap + bytes.toString("utf8", start);
}
