// oxlint-disable-next-line effecttsgo/node-builtin-import -- Load the three baseline blobs synchronously before any benchmarks start.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";

const ref = process.env["T3_TERMINAL_BASELINE_REF"];
if (!ref || !/^[a-f0-9]{7,40}$/.test(ref)) {
  throw new Error("Set T3_TERMINAL_BASELINE_REF to the baseline commit SHA");
}

// Load the baseline's terminal modules at their original URLs so the fixture and
// all unchanged dependencies are identical without a second checkout.
const sources = new Map(
  ["Manager.ts", "NodePtyAdapter.ts", "OutputProtocol.ts"].map((name) => {
    const path = `apps/server/src/terminal/${name}`;
    return [
      new URL(`../../src/terminal/${name}`, import.meta.url).href,
      NodeChildProcess.execFileSync("git", ["show", `${ref}:${path}`], { encoding: "utf8" }),
    ];
  }),
);
NodeModule.registerHooks({
  load(url, context, nextLoad) {
    const source = sources.get(url);
    return source === undefined
      ? nextLoad(url, context)
      : { format: "module-typescript", source, shortCircuit: true };
  },
});
