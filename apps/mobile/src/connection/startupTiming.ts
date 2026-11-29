import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { AsyncResult, Atom } from "effect/reactivity";

import { markStartup } from "../lib/startupTiming";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentShell } from "../state/shell";
import { environmentCatalog } from "./catalog";

export function trackStartupConnection() {
  let authenticated = false;
  const phaseAtom = Atom.make((get) => {
    let connected = false;
    for (const id of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
      const phase = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
      if (phase?.phase !== "connected") continue;
      connected = true;
      if (get(environmentShell.statusAtom(id)) === "live") return "live";
    }
    return connected ? "connected" : "waiting";
  });
  const stop = appAtomRegistry.subscribe(
    phaseAtom,
    (phase) => {
      if (phase === "waiting") return;
      if (!authenticated) {
        authenticated = true;
        markStartup("authenticated-connection");
      }
      if (phase === "live") {
        markStartup("current-server-state");
        queueMicrotask(() => stop());
      }
    },
    { immediate: true },
  );
  return stop;
}
