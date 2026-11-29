import type { TerminalAttachStreamEvent } from "@t3tools/contracts";

export const subscribers = ["primary", "stalled", "resumed", "side"] as const;
export type Subscriber = (typeof subscribers)[number];

export type Command =
  | {
      type: "open";
      url: string;
      name: Subscriber;
      threadId: string;
      terminalId: string;
      tag: string;
      autoAck: boolean;
    }
  | { type: "resume" | "close"; name: Subscriber };

export type ClientEvent =
  | { type: "snapshot"; name: Subscriber; count: number; resyncMs: number | null }
  | { type: "closed"; name: Subscriber }
  | {
      type: "exit";
      name: Subscriber;
      code: number | null;
      sawAnsi: boolean;
      sawEnd: boolean;
      gaps: number;
    }
  | { type: "receipt"; index: number; at: number };

function connect(command: Extract<Command, { type: "open" }>) {
  const { url, name, threadId, terminalId, tag } = command;
  const send = (event: ClientEvent) => {
    if (process.connected) process.send?.(event, () => {});
  };
  const ws = new WebSocket(url);
  let autoAck = command.autoAck;
  let pendingAcks = 0;
  let snapshots = 0;
  let resumedAt: number | undefined;
  let tail = "";
  let sawAnsi = false;
  let sawEnd = false;
  let lastSequence: number | undefined;
  let gaps = 0;
  const ack = () => {
    while (autoAck && pendingAcks > 0 && ws.readyState === WebSocket.OPEN) {
      pendingAcks--;
      ws.send(JSON.stringify({ _tag: "Ack", requestId: name }));
    }
  };
  const exit = (code: number | null) => send({ type: "exit", name, code, sawAnsi, sawEnd, gaps });
  ws.addEventListener("open", () => {
    ws.send(
      JSON.stringify({
        _tag: "Request",
        id: name,
        tag,
        payload: { threadId, terminalId },
        headers: [],
      }),
    );
  });
  ws.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data)) as {
      _tag: string;
      values?: TerminalAttachStreamEvent[];
    };
    if (message._tag !== "Chunk" || !message.values) return;
    for (const event of message.values) {
      if (event.type === "snapshot") {
        lastSequence = event.snapshot.sequence;
        snapshots++;
        send({
          type: "snapshot",
          name,
          count: snapshots,
          resyncMs: snapshots > 1 && resumedAt !== undefined ? performance.now() - resumedAt : null,
        });
        if (event.snapshot.status === "exited") exit(event.snapshot.exitCode);
      } else {
        if ("sequence" in event && event.sequence !== undefined) {
          if (lastSequence !== undefined && event.sequence !== lastSequence + 1) gaps++;
          lastSequence = event.sequence;
        }
        if (event.type === "exited") exit(event.exitCode);
      }
      if (event.type !== "output") continue;
      const text = tail + event.data;
      if (name === "primary") {
        sawAnsi ||= text.includes("\x1b[32mfixture-25\x1b[0m:");
        sawEnd ||= text.includes("fixture-25-finished");
        tail = text.slice(-40);
      } else if (name === "side") {
        const lines = text.split("\n");
        tail = lines.pop()!;
        for (const line of lines) {
          const match = /receipt:(\d+)\r?$/.exec(line);
          if (match)
            send({
              type: "receipt",
              index: Number(match[1]),
              at: performance.timeOrigin + performance.now(),
            });
        }
      }
    }
    pendingAcks++;
    ack();
  });
  ws.addEventListener("close", () => send({ type: "closed", name }));
  return {
    resume: () => {
      resumedAt = performance.now();
      autoAck = true;
      ack();
    },
    close: () => ws.close(),
  };
}

if (import.meta.main) {
  const connections = new Map<Subscriber, ReturnType<typeof connect>>();
  process.on("message", (command: Command) => {
    if (command.type === "open") connections.set(command.name, connect(command));
    else connections.get(command.name)?.[command.type]();
  });
  process.on("disconnect", () => {
    for (const connection of connections.values()) connection.close();
  });
}
