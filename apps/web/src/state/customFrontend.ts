import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";

const desktopBridge = () => (typeof window === "undefined" ? undefined : window.desktopBridge);

export const canChooseCustomFrontend = () => desktopBridge()?.chooseCustomFrontend !== undefined;

const probe = (origin: string) =>
  Effect.promise(() =>
    (desktopBridge()?.probeCustomFrontend?.(origin) ?? Promise.resolve(false)).catch(() => false),
  );

const probeAll = (origins: ReadonlyArray<string>) =>
  Effect.filter(origins, probe, { concurrency: "unbounded" });

// A port can be listed before its Vite serves the signed endpoint, so misses get one late retry.
const probeWithRetry = (origins: ReadonlyArray<string>) =>
  Stream.fromEffect(probeAll(origins)).pipe(
    Stream.flatMap((found) => {
      const missed = origins.filter((origin) => !found.includes(origin));
      if (missed.length === 0) return Stream.make(found);
      const late = Effect.sleep("3 seconds").pipe(
        Effect.andThen(probeAll(missed)),
        Effect.map((more) => [...found, ...more]),
      );
      return Stream.concat(Stream.make(found), Stream.fromEffect(late));
    }),
    Stream.map((found): ReadonlySet<string> => new Set(found)),
  );

// Keyed by the origins in view, so a restarted dev server on the same port keeps its answer.
const probesAtom = Atom.family((key: string) =>
  Atom.make(probeWithRetry(key.split(" "))).pipe(
    Atom.setIdleTTL(60_000),
    Atom.withLabel(`desktop:custom-frontend-probe:${key}`),
  ),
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

/** With no `url`, the picker opens filled in with the saved frontend, like the menu's entry. */
export function chooseCustomFrontend(url?: string): Promise<void> {
  const bridge = desktopBridge()?.chooseCustomFrontend;
  if (bridge === undefined) return Promise.resolve();
  return url === undefined ? bridge() : bridge(new URL(url).origin);
}

/** Whether this desktop window currently runs a custom frontend. */
export function isCustomFrontendActive(): boolean {
  return desktopBridge()?.isCustomFrontend?.() === true;
}

/** The branch the running web bundle was built from, when this window runs a custom frontend. */
export function customFrontendBranch(): string | null {
  if (desktopBridge()?.isCustomFrontend?.() !== true) return null;
  return import.meta.env.VITE_SOURCE_BRANCH || "";
}

export function restoreBundledFrontend(): Promise<void> {
  return desktopBridge()?.restoreBundledFrontend?.() ?? Promise.resolve();
}
