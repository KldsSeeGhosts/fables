import * as NodeEvents from "node:events";
import * as NodeReadline from "node:readline";

if (process.argv[2] === "echo") {
  for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
    process.stdout.write(`receipt:${line}\n`);
  }
} else {
  const rate = Number(process.argv[2]) * 1024 * 1024;
  const ticks = Number(process.argv[3]) * 100;
  const prefix = "\x1b[32mfixture-25\x1b[0m:";
  const line = prefix.padEnd(255, "x") + "\n";
  const block = line.repeat(256);
  const start = performance.now();
  let written = 0;
  for (let tick = 1; tick <= ticks; tick++) {
    await new Promise<void>((resolve) =>
      // oxlint-disable-next-line effecttsgo/global-timers -- The fixture's independent process owns its write cadence.
      setTimeout(resolve, Math.max(0, start + tick * 10 - performance.now())),
    );
    const target = Math.floor((tick * rate) / 100 / line.length) * line.length;
    while (written < target) {
      const data = block.slice(0, target - written);
      written += data.length;
      if (!process.stdout.write(data)) await NodeEvents.EventEmitter.once(process.stdout, "drain");
    }
  }
  await new Promise<void>((resolve) => {
    process.stdout.write("\x1b[0mfixture-25-finished\n", () => resolve());
  });
  process.exitCode = 23;
}
