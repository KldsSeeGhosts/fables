// @effect-diagnostics nodeBuiltinImport:off -- The decoder runs off the server thread, including in packaged builds.
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeWorkerThreads from "node:worker_threads";
import type { AssetImageSize } from "@t3tools/contracts";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import {
  mediaFileRevision,
  readMediaFileHeader,
  statMediaFile,
  type OpenMediaFile,
} from "./MediaFile.ts";

const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_INPUT_PIXELS = 16_000_000;
const rasterExtension = /\.(?:png|jpe?g|gif|webp)$/i;
const permit = Semaphore.makeUnsafe(1);
const inFlight = new Map<string, Deferred.Deferred<Uint8Array | null>>();
const encodeCacheKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.Number])),
);

type FallbackReason = "animated" | "decode" | "oversize" | "timeout" | "unsupported" | "worker";
type EncodeResult = Uint8Array | FallbackReason | "within-bounds";

export const canResizeImage = (path: string) => rasterExtension.test(path);

// Inline worker source also runs from the single-executable CLI.
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const codec = import(workerData.codecUrl).then((codec) => {
  codec.setDefaultMaxPixels(workerData.maxPixels);
  return codec;
}).catch(() => null);
async function resize(bytes, size) {
  const library = await codec;
  if (!library) return "worker";
  const { PngDecoder, JpegDecoder, GifDecoder, WebPDecoder, Transform, Interpolation, encodeJpg, encodePng } = library;
  const decoder = [PngDecoder, JpegDecoder, GifDecoder, WebPDecoder]
    .map((Codec) => new Codec())
    .find((candidate) => candidate.isValidFile(bytes));
  if (!decoder) return "unsupported";
  const info = decoder.startDecode(bytes);
  if (!info) return "decode";
  if (info.isAnimated || info.hasAnimation || decoder.numFrames > 1) return "animated";
  const image = decoder.decodeFrame(0);
  if (!image) return "decode";
  const orientation = image.exifData.imageIfd.orientation;
  const swapAxes = orientation >= 5 && orientation <= 8;
  const width = swapAxes ? image.height : image.width;
  const height = swapAxes ? image.width : image.height;
  const scale = size / Math.max(width, height);
  if (scale >= 1) return "within-bounds";
  const resized = Transform.copyResize({
    image,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    interpolation: Interpolation.average,
  });
  if (resized.hasAlpha) {
    for (const pixel of resized) {
      if (pixel.aNormalized < 1) return encodePng({ image: resized });
    }
  }
  return encodeJpg({ image: resized, quality: 86, skipExif: true });
}
parentPort.on("message", async ({ bytes, size }) => {
  const result = await resize(bytes, size).catch(() => "decode");
  parentPort.postMessage(result, result instanceof Uint8Array ? [result.buffer] : []);
});
`;

let idleOrBusyWorker: NodeWorkerThreads.Worker | undefined;

function getWorker() {
  if (idleOrBusyWorker) return idleOrBusyWorker;
  const codecUrl = NodeURL.pathToFileURL(
    NodeModule.createRequire(import.meta.url).resolve("image-in-browser"),
  ).href;
  const worker = new NodeWorkerThreads.Worker(workerSource, {
    eval: true,
    execArgv: [],
    workerData: { codecUrl, maxPixels: MAX_INPUT_PIXELS },
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  const forget = () => {
    if (idleOrBusyWorker === worker) idleOrBusyWorker = undefined;
  };
  worker.on("error", forget);
  worker.once("exit", forget);
  idleOrBusyWorker = worker;
  return worker;
}

const encodeDerivative = (bytes: Uint8Array, size: AssetImageSize) =>
  Effect.promise(
    (signal) =>
      new Promise<EncodeResult>((resolve) => {
        let worker: NodeWorkerThreads.Worker;
        try {
          worker = getWorker();
        } catch {
          resolve("worker");
          return;
        }

        const finish = (result: EncodeResult) => {
          signal.removeEventListener("abort", terminate);
          worker.removeListener("message", finish);
          worker.removeListener("error", failed);
          worker.removeListener("exit", failed);
          worker.unref();
          resolve(result);
        };
        const failed = () => finish("worker");
        const terminate = () => {
          idleOrBusyWorker = undefined;
          void worker.terminate().catch(() => undefined);
          finish("timeout");
        };
        signal.addEventListener("abort", terminate, { once: true });
        worker.once("message", finish);
        worker.once("error", failed);
        worker.once("exit", failed);
        worker.ref();
        try {
          worker.postMessage({ bytes, size }, [bytes.buffer as ArrayBuffer]);
        } catch {
          failed();
        }
      }),
  ).pipe(Effect.timeoutOption("5 seconds"), Effect.map(Option.getOrElse(() => "timeout" as const)));

export const readImageDerivative = Effect.fn("AssetAccess.readImageDerivative")(function* (
  sourcePath: string,
  file: OpenMediaFile,
  size: AssetImageSize,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const revision = mediaFileRevision(file.info);
  const cacheKey = Hex.encode(
    yield* digest.digest(
      Digest.sha256,
      new TextEncoder().encode(encodeCacheKey([sourcePath, revision, size])),
    ),
  );
  const directory = path.join(config.stateDir, ServerConfig.IMAGE_DERIVATIVE_CACHE_DIR);
  const cachePath = path.join(directory, cacheKey);
  const originalMarker = `${cachePath}.original`;
  const readCached = Effect.gen(function* () {
    const bytes = yield* fileSystem.readFile(cachePath).pipe(Effect.orElseSucceed(() => null));
    if (bytes !== null) return Option.some(bytes);
    const knownOriginal = yield* fileSystem
      .exists(originalMarker)
      .pipe(Effect.orElseSucceed(() => false));
    return knownOriginal ? Option.some(null) : Option.none();
  });
  const cached = yield* readCached;
  if (Option.isSome(cached)) return cached.value;

  const claim = Effect.sync(() => {
    const pending = inFlight.get(cachePath);
    if (pending) return { pending, owner: false };
    const result = Deferred.makeUnsafe<Uint8Array | null>();
    inFlight.set(cachePath, result);
    return { pending: result, owner: true };
  });
  const generate = permit.withPermit(
    Effect.gen(function* () {
      const cached = yield* readCached;
      if (Option.isSome(cached)) return cached.value;

      const encode = Effect.gen(function* () {
        if (file.info.size > MAX_INPUT_BYTES) return "oversize" as const;
        const dimensions = readImageDimensions(
          yield* readMediaFileHeader(sourcePath, file, IMAGE_DIMENSIONS_HEADER_BYTES),
        );
        if (dimensions === null) return "unsupported" as const;
        if (dimensions.width * dimensions.height > MAX_INPUT_PIXELS) return "oversize" as const;
        if (Math.max(dimensions.width, dimensions.height) <= size) return "within-bounds" as const;
        const bytes = yield* readMediaFileHeader(sourcePath, file, Number(file.info.size));
        return yield* encodeDerivative(bytes, size);
      });
      const encoded = yield* encode.pipe(Effect.orElseSucceed(() => "read" as const));
      const bytes = encoded instanceof Uint8Array ? encoded : null;
      if (typeof encoded === "string" && encoded !== "within-bounds") {
        yield* Effect.logDebug("Image derivative fell back to the original.", {
          reason: encoded,
        });
      }
      const current = yield* statMediaFile(sourcePath, file).pipe(Effect.orElseSucceed(() => null));
      if (!current || mediaFileRevision(current) !== revision) return null;

      yield* Effect.gen(function* () {
        yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const temporary = yield* fileSystem.makeTempFileScoped({ directory, prefix: "pending-" });
        yield* fileSystem.writeFile(temporary, bytes ?? new Uint8Array(0));
        yield* fileSystem.rename(temporary, bytes === null ? originalMarker : cachePath);
      }).pipe(
        Effect.scoped,
        Effect.catch(() =>
          Effect.logDebug("Image derivative cache write failed.", { reason: "cache-write" }),
        ),
      );
      return bytes;
    }),
  );
  return yield* Effect.acquireUseRelease(
    claim,
    ({ pending, owner }) => (owner ? generate : Deferred.await(pending)),
    ({ pending, owner }, exit) =>
      Effect.sync(() => {
        if (!owner) return;
        inFlight.delete(cachePath);
        Deferred.doneUnsafe(pending, Effect.succeed(Exit.isSuccess(exit) ? exit.value : null));
      }),
  );
});
