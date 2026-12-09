import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";

const desktopBridge = () => (typeof window === "undefined" ? undefined : window.desktopBridge);

const canChooseCustomFrontend = () => desktopBridge()?.chooseCustomFrontend !== undefined;

const probe = (origin: string) =>
  Effect.promise(() =>
    (desktopBridge()?.probeCustomFrontend?.(origin) ?? Promise.resolve(false)).catch(() => false),
  );

// Keyed by the origins in view, so a restarted dev server on the same port keeps its answer.
const probesAtom = Atom.family((key: string) =>
  Atom.make(
    Effect.filter(key.split(" "), probe, { concurrency: "unbounded" }).pipe(
      Effect.map((origins): ReadonlySet<string> => new Set(origins)),
    ),
  ).pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`desktop:custom-frontend-probe:${key}`)),
);

const NONE: ReadonlySet<string> = new Set();
const NOT_PROBED = Atom.make(AsyncResult.success(NONE)).pipe(
  Atom.withLabel("desktop:custom-frontend-probe:none"),
);

/** The origins among `urls` that serve a Fables frontend this window could switch to. */
export function useCustomFrontendOrigins(urls: ReadonlyArray<string | null>): ReadonlySet<string> {
  const key = [...new Set(urls.flatMap((url) => (url === null ? [] : [new URL(url).origin])))]
    .sort()
    .join(" ");
  const result = useAtomValue(
    key === "" || !canChooseCustomFrontend() ? NOT_PROBED : probesAtom(key),
  );
  return AsyncResult.isSuccess(result) ? result.value : NONE;
}

export function chooseCustomFrontend(url: string): Promise<void> {
  return desktopBridge()?.chooseCustomFrontend?.(new URL(url).origin) ?? Promise.resolve();
}

/** The branch the running web bundle was built from, when this window runs a custom frontend. */
export function customFrontendBranch(): string | null {
  if (desktopBridge()?.isCustomFrontend?.() !== true) return null;
  return import.meta.env.VITE_SOURCE_BRANCH || "";
}

export function restoreBundledFrontend(): Promise<void> {
  return desktopBridge()?.restoreBundledFrontend?.() ?? Promise.resolve();
}
