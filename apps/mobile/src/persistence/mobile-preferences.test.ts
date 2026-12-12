import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ThreadId } from "@t3tools/contracts";
import { resolveThreadToolCallVisibility } from "@t3tools/client-runtime/tool-call-visibility";
import { vi } from "vite-plus/test";
import { createMobileThemeSelectionPatch, resolveMobileThemeIds } from "../lib/mobileTheme";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

function makeStores(initialPayload: string | null) {
  let preferencesJson = initialPayload;
  const secureValues = new Map<string, string>();
  const database = MobileDatabase.MobileDatabase.of({
    loadCache: () => Effect.die("unused"),
    listCache: () => Effect.die("unused"),
    saveCache: () => Effect.die("unused"),
    retainThreadCache: () => Effect.void,
    awaitThreadCacheSweep: Effect.never,
    sweepThreadCache: Effect.die("unused"),
    removeCache: () => Effect.die("unused"),
    clearCacheKind: () => Effect.die("unused"),
    clearEnvironmentCache: () => Effect.die("unused"),
    clearAllCaches: Effect.die("unused"),
    inspectCaches: Effect.die("unused"),
    loadPreferencesJson: Effect.sync(() =>
      preferencesJson === null
        ? Option.none()
        : Option.some({ payload: preferencesJson, updatedAt: 1 }),
    ),
    savePreferencesJson: (payload) =>
      Effect.sync(() => {
        preferencesJson = payload;
      }),
  });
  const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => secureValues.get(key) ?? null),
    setItem: (key, value) =>
      Effect.sync(() => {
        secureValues.set(key, value);
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        secureValues.delete(key);
      }),
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provide(MobilePreferences.layer),
      Effect.provideService(MobileDatabase.MobileDatabase, database),
      Effect.provideService(MobileSecureStorage.MobileSecureStorage, secureStorage),
    );
  return { provide, readPayload: () => preferencesJson };
}

describe("mobile appearance preferences", () => {
  it.effect("resolves stored Fables selections without rewriting preferences on load", () =>
    Effect.gen(function* () {
      for (const [stored, expected] of [
        [{ themeId: "t3-code" }, { light: "ksg-salon", dark: "ksg-salon" }],
        [
          { themeId: "ocean", lightThemeId: "t3-code", darkThemeId: "t3-code" },
          { light: "ksg-salon", dark: "ksg-salon" },
        ],
        [
          { themeId: "t3-code", lightThemeId: "t3-code-classic" },
          { light: "t3-code-classic", dark: "ksg-salon" },
        ],
        [
          { lightThemeId: "material-you", darkThemeId: "ksg-salon" },
          { light: "material-you", dark: "ksg-salon" },
        ],
      ]) {
        const payload = JSON.stringify(stored);
        const memory = makeStores(payload);
        const store = yield* MobilePreferences.MobilePreferencesStore.pipe(memory.provide);
        const preferences = yield* store.load.pipe(memory.provide);

        expect(preferences).toEqual(stored);
        expect(resolveMobileThemeIds(preferences)).toEqual(expected);
        expect(memory.readPayload()).toBe(payload);
      }
    }),
  );

  it.effect("preserves the other appearance when choosing a theme for one mode", () =>
    Effect.gen(function* () {
      const memory = makeStores(JSON.stringify({ themeId: "grove", lightThemeId: "t3-code" }));
      const store = yield* MobilePreferences.MobilePreferencesStore.pipe(memory.provide);
      const preferences = yield* store.load.pipe(memory.provide);
      const patch = createMobileThemeSelectionPatch(
        resolveMobileThemeIds(preferences),
        "dark",
        "light",
        "ksg-salon",
      );

      const saved = yield* store.savePatch(patch).pipe(memory.provide);
      expect(saved).toEqual({ themeId: "grove", lightThemeId: "ksg-salon", darkThemeId: "grove" });
    }),
  );
});

describe("mobile preferences tool-call visibility", () => {
  it.effect("parses, saves, and applies the Duet visibility to Captain threads only", () =>
    Effect.gen(function* () {
      const memory = makeStores(
        JSON.stringify({ toolCallVisibility: "showAll", duetToolCallVisibility: "zen" }),
      );
      const store = yield* MobilePreferences.MobilePreferencesStore.pipe(memory.provide);

      expect(yield* store.load.pipe(memory.provide)).toMatchObject({
        toolCallVisibility: "showAll",
        duetToolCallVisibility: "zen",
      });

      const saved = yield* store
        .savePatch({ duetToolCallVisibility: "hideAll" })
        .pipe(memory.provide);
      expect(saved.duetToolCallVisibility).toBe("hideAll");
      expect(JSON.parse(memory.readPayload() ?? "{}")).toMatchObject({
        toolCallVisibility: "showAll",
        duetToolCallVisibility: "hideAll",
      });

      for (const [threadId, expected] of [
        [ThreadId.make("captain:example:0"), "hideAll"],
        [ThreadId.make("ordinary-thread"), "showAll"],
      ] as const) {
        expect(
          resolveThreadToolCallVisibility({
            threadId,
            toolCallVisibility: saved.toolCallVisibility ?? "showAll",
            duetToolCallVisibility: saved.duetToolCallVisibility,
          }),
        ).toBe(expected);
      }
    }),
  );

  it.effect("drops an invalid stored Duet visibility", () =>
    Effect.gen(function* () {
      const memory = makeStores(
        JSON.stringify({ toolCallVisibility: "showAll", duetToolCallVisibility: "hidden" }),
      );
      const store = yield* MobilePreferences.MobilePreferencesStore.pipe(memory.provide);
      expect(yield* store.load.pipe(memory.provide)).toEqual({ toolCallVisibility: "showAll" });
    }),
  );
});

describe("mobile preferences Duet finished expansion", () => {
  it.effect("keeps string Duet keys and drops anything else", () =>
    Effect.gen(function* () {
      const memory = makeStores(
        JSON.stringify({ expandedDuetFinished: ["env:duet", 4, null, "", "env:duet"] }),
      );
      const store = yield* MobilePreferences.MobilePreferencesStore.pipe(memory.provide);
      expect(yield* store.load.pipe(memory.provide)).toEqual({
        expandedDuetFinished: ["env:duet"],
      });
    }),
  );
});
