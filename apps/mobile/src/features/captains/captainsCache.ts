import { Captain, EnvironmentId, FleetChorusHome } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import * as Runtime from "../../lib/runtime";
import * as MobileDatabase from "../../persistence/mobile-database";
import { appAtomRegistry } from "../../state/atom-registry";
import { sameChorusHome } from "./fleetChorusHome";

const CACHE_KIND = "captains";
const CACHE_KEY = "list";
const CHORUS_CACHE_KEY = "chorus-home";
const CACHE_SCHEMA_VERSION = 1;

const StoredCaptains = Schema.Struct({
  schemaVersion: Schema.Literal(CACHE_SCHEMA_VERSION),
  environmentId: EnvironmentId,
  // Captain carries the optional server-computed assistant excerpt through this cache.
  captains: Schema.Array(Captain),
});
const StoredChorusHome = Schema.Struct({
  schemaVersion: Schema.Literal(CACHE_SCHEMA_VERSION),
  environmentId: EnvironmentId,
  home: FleetChorusHome,
});
const decodeStoredEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([StoredCaptains, StoredChorusHome])),
);
const encodeStoredCaptains = Schema.encodeEffect(Schema.fromJsonString(StoredCaptains));
const encodeStoredChorusHome = Schema.encodeEffect(Schema.fromJsonString(StoredChorusHome));

export type CachedCaptains = ReadonlyMap<EnvironmentId, ReadonlyArray<Captain>>;

const EMPTY_CACHE = {
  captains: new Map<EnvironmentId, ReadonlyArray<Captain>>(),
  chorusHomes: new Map<EnvironmentId, FleetChorusHome>(),
};
const captainsCacheRuntime = Atom.runtime(Runtime.layer);

// Payloads last read or written, so an unchanged live list is not rewritten.
const persistedPayloads = new Map<EnvironmentId, string>();

/** Each environment's Captains from its last live list, read once at launch. */
const captainDirectoryCacheAtom = captainsCacheRuntime
  .atom(
    MobileDatabase.MobileDatabase.pipe(
      Effect.flatMap((database) => database.listCache(CACHE_KIND)),
      Effect.flatMap((payloads) =>
        Effect.gen(function* () {
          const captains = new Map<EnvironmentId, ReadonlyArray<Captain>>();
          const chorusHomes = new Map<EnvironmentId, FleetChorusHome>();
          for (const payload of payloads) {
            const stored = yield* decodeStoredEntry(payload).pipe(Effect.orElseSucceed(() => null));
            if (stored === null) continue;
            if ("captains" in stored) {
              persistedPayloads.set(stored.environmentId, payload);
              captains.set(stored.environmentId, stored.captains);
            } else {
              chorusHomes.set(stored.environmentId, stored.home);
            }
          }
          return { captains, chorusHomes };
        }),
      ),
      Effect.catch((error) =>
        Effect.logWarning("Could not read cached Captains.", error).pipe(Effect.as(EMPTY_CACHE)),
      ),
    ),
  )
  .pipe(Atom.keepAlive, Atom.withLabel("mobile:captains:cached"));

export const cachedCaptainsAtom = Atom.make(
  (get): CachedCaptains =>
    AsyncResult.getOrElse(get(captainDirectoryCacheAtom), () => EMPTY_CACHE).captains,
);

const updatedChorusHomesAtom = Atom.make<ReadonlyMap<EnvironmentId, FleetChorusHome | null>>(
  new Map(),
).pipe(Atom.keepAlive);

export const cachedChorusHomesAtom = Atom.make(
  (get): ReadonlyMap<EnvironmentId, FleetChorusHome> => {
    const stored = AsyncResult.getOrElse(
      get(captainDirectoryCacheAtom),
      () => EMPTY_CACHE,
    ).chorusHomes;
    const updated = get(updatedChorusHomesAtom);
    if (updated.size === 0) return stored;
    const homes = new Map(stored);
    for (const [id, home] of updated) {
      if (home === null) homes.delete(id);
      else homes.set(id, home);
    }
    return homes;
  },
);

/** True once the launch read has finished, whether or not it found anything. */
export const captainsCacheReadAtom = Atom.make(
  (get) => get(captainDirectoryCacheAtom)._tag !== "Initial",
).pipe(Atom.withLabel("mobile:captains:cache-read"));

export function persistChorusHomes(changes: ReadonlyMap<EnvironmentId, FleetChorusHome | null>) {
  if (changes.size === 0) return;
  const cached = appAtomRegistry.get(cachedChorusHomesAtom);
  const updated = new Map(appAtomRegistry.get(updatedChorusHomesAtom));
  for (const [environmentId, home] of changes) {
    if (sameChorusHome(cached.get(environmentId) ?? null, home)) continue;
    updated.set(environmentId, home);
    void Runtime.runtime.runPromise(
      Effect.gen(function* () {
        const database = yield* MobileDatabase.MobileDatabase;
        if (home === null) {
          yield* database.removeCache(environmentId, CACHE_KIND, CHORUS_CACHE_KEY);
        } else {
          const payload = yield* encodeStoredChorusHome({
            schemaVersion: CACHE_SCHEMA_VERSION,
            environmentId,
            home,
          });
          yield* database.saveCache(
            environmentId,
            CACHE_KIND,
            CHORUS_CACHE_KEY,
            CACHE_SCHEMA_VERSION,
            payload,
          );
        }
      }).pipe(
        Effect.catch((error) => Effect.logWarning("Could not cache the Chorus home.", error)),
      ),
    );
  }
  appAtomRegistry.set(updatedChorusHomesAtom, updated);
}

/** Keeps the environment's live Captains for the next launch's first frame. */
export function persistCaptains(environmentId: EnvironmentId, captains: ReadonlyArray<Captain>) {
  void Runtime.runtime.runPromise(
    Effect.gen(function* () {
      const payload = yield* encodeStoredCaptains({
        schemaVersion: CACHE_SCHEMA_VERSION,
        environmentId,
        captains,
      });
      if (persistedPayloads.get(environmentId) === payload) return;
      persistedPayloads.set(environmentId, payload);
      const database = yield* MobileDatabase.MobileDatabase;
      yield* database.saveCache(
        environmentId,
        CACHE_KIND,
        CACHE_KEY,
        CACHE_SCHEMA_VERSION,
        payload,
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => persistedPayloads.delete(environmentId)).pipe(
          Effect.andThen(Effect.logWarning("Could not cache Captains.", error)),
        ),
      ),
    ),
  );
}
