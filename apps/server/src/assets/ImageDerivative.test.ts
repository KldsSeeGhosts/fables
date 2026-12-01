// @effect-diagnostics nodeBuiltinImport:off -- simulate a worker that stops responding to resize requests.
import * as NodeWorkerThreads from "node:worker_threads";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { encodePng, MemoryImage } from "image-in-browser";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { readImageDerivative } from "./ImageDerivative.ts";
import { sweepImageDerivativeCache } from "./ImageDerivativeCache.ts";
import { openMediaFile } from "./MediaFile.ts";

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-image-derivative-test-" }).pipe(
  Layer.provideMerge(platform),
);

it.effect("remembers a timed-out resize and skips the worker for oversize inputs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const source = path.join(root, "screen.png");
    yield* fs.writeFile(source, encodePng({ image: new MemoryImage({ width: 800, height: 500 }) }));
    const file = yield* openMediaFile(source);
    if (!file) return yield* Effect.die("Missing test image");

    const posted = yield* Deferred.make<void>();
    using post = vi
      .spyOn(NodeWorkerThreads.Worker.prototype, "postMessage")
      .mockImplementation(() => {
        Deferred.doneUnsafe(posted, Effect.void);
      });
    const resize = readImageDerivative(source, file, 400);
    const first = yield* Effect.forkChild(resize);
    yield* Deferred.await(posted);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(first)).toBeNull();
    expect(yield* resize).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);

    const tooLarge = path.join(root, "large.png");
    yield* fs.writeFile(tooLarge, new Uint8Array(20 * 1024 * 1024 + 1));
    const largeFile = yield* openMediaFile(tooLarge);
    if (!largeFile) return yield* Effect.die("Missing oversize test image");
    expect(yield* readImageDerivative(tooLarge, largeFile, 400)).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
    const directory = path.join(config.stateDir, ServerConfig.IMAGE_DERIVATIVE_CACHE_DIR);
    const entries = yield* fs.readDirectory(directory);
    expect(entries).toHaveLength(2);
    for (const name of entries) {
      expect((yield* fs.stat(path.join(directory, name))).size).toBe(0n);
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("sweeps expired variants and markers without removing newer or unrelated files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const nowSeconds = 1_800_000_000;
    const oldSeconds = nowSeconds - 30 * 24 * 60 * 60;
    for (const [name, modified] of [
      ["a".repeat(64), oldSeconds],
      [`${"b".repeat(64)}.original`, oldSeconds],
      ["c".repeat(64), nowSeconds],
      ["notes.txt", oldSeconds],
    ] as const) {
      const entry = path.join(directory, name);
      yield* fs.writeFile(entry, name.startsWith("a") ? Uint8Array.of(14) : new Uint8Array(0));
      yield* fs.utimes(entry, modified, modified);
    }
    yield* sweepImageDerivativeCache(directory, nowSeconds * 1000);
    expect((yield* fs.readDirectory(directory)).toSorted()).toEqual(["c".repeat(64), "notes.txt"]);
  }).pipe(Effect.provide(platform)),
);
