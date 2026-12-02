import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { AsyncResult, Atom } from "effect/reactivity";

import { markStartup } from "../lib/startupTiming";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentShell } from "../state/shell";
import { environmentCatalog } from "./catalog";

export function trackStartupConnection() {
  let authenticated = false;
  let firstUsableHost = false;
  const phaseAtom = Atom.make((get) => {
    let connected = false;
    let usable = false;
    for (const id of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
      const phase = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
      const shellStatus = get(environmentShell.statusAtom(id));
      if (shellStatus !== "empty") usable = true;
      if (phase?.phase !== "connected") continue;
      connected = true;
      if (shellStatus === "live") return "live";
    }
    return usable ? "usable" : connected ? "connected" : "waiting";
  });
  const stop = appAtomRegistry.subscribe(
    phaseAtom,
    (phase) => {
      if (phase === "waiting") return;
      if ((phase === "connected" || phase === "live") && !authenticated) {
        authenticated = true;
        markStartup("authenticated-connection");
      }
      if (phase === "usable" && !firstUsableHost) {
        firstUsableHost = true;
        markStartup("first-usable-host");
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
