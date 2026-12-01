// @effect-diagnostics nodeBuiltinImport:off -- The decoder runs off the server thread, including in packaged builds.
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeWorkerThreads from "node:worker_threads";
import type { AssetImageSize } from "@t3tools/contracts";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";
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
const permits = Semaphore.makeUnsafe(2);
const encodeCacheKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.Number])),
);

class ImageDerivativeWorkerError extends Schema.TaggedError<ImageDerivativeWorkerError>()(
  "ImageDerivativeWorkerError",
  {
    cause: Schema.Defect(),
  },
) {}

export const canResizeImage = (path: string) => rasterExtension.test(path);

// Inline worker source also runs from the single-executable CLI.
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { codecUrl, bytes, size, maxPixels } = workerData;
async function resize() {
  const { PngDecoder, JpegDecoder, GifDecoder, WebPDecoder, Transform, Interpolation, encodeJpg, encodePng, setDefaultMaxPixels } =
    await import(codecUrl);
  setDefaultMaxPixels(maxPixels);
  const decoder = [PngDecoder, JpegDecoder, GifDecoder, WebPDecoder]
    .map((Codec) => new Codec())
    .find((candidate) => candidate.isValidFile(bytes));
  const info = decoder?.startDecode(bytes);
  if (!info || info.isAnimated || info.hasAnimation || decoder.numFrames > 1) return null;
  const image = decoder.decodeFrame(0);
  if (!image) return null;
  const scale = size / Math.max(image.width, image.height);
  if (scale >= 1) return null;
  const resized = Transform.copyResize({
    image,
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
    interpolation: Interpolation.average,
  });
  if (resized.hasAlpha) {
    for (const pixel of resized) {
      if (pixel.aNormalized < 1) return encodePng({ image: resized });
    }
  }
  return encodeJpg({ image: resized, quality: 86, skipExif: true });
}
resize().then(
  (result) => parentPort.postMessage(result, result ? [result.buffer] : []),
  () => parentPort.postMessage(null),
);
`;

const encodeDerivative = (bytes: Uint8Array, size: AssetImageSize) =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<Uint8Array | null>((resolve, reject) => {
        const codecUrl = NodeURL.pathToFileURL(
          NodeModule.createRequire(import.meta.url).resolve("image-in-browser"),
        ).href;
        const worker = new NodeWorkerThreads.Worker(workerSource, {
          eval: true,
          execArgv: [],
          workerData: { codecUrl, bytes, size, maxPixels: MAX_INPUT_PIXELS },
          transferList: [bytes.buffer as ArrayBuffer],
        });
        const terminate = () => void worker.terminate();
        signal.addEventListener("abort", terminate, { once: true });
        worker.once("message", (result: Uint8Array | null) => resolve(result));
        worker.once("error", reject);
        worker.once("exit", () => {
          signal.removeEventListener("abort", terminate);
          resolve(null);
        });
      }),
    catch: (cause) => new ImageDerivativeWorkerError({ cause }),
  }).pipe(Effect.timeoutOption("5 seconds"), Effect.map(Option.getOrNull));

export const readImageDerivative = Effect.fn("AssetAccess.readImageDerivative")(function* (
  sourcePath: string,
  file: OpenMediaFile,
  size: AssetImageSize,
) {
  if (file.info.size > MAX_INPUT_BYTES) return null;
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
  const readCached = fileSystem.readFile(cachePath).pipe(Effect.orElseSucceed(() => null));
  const cached = yield* readCached;
  if (cached !== null) return cached;

  return yield* permits.withPermit(
    Effect.gen(function* () {
      const cached = yield* readCached;
      if (cached !== null) return cached;

      const dimensions = readImageDimensions(
        yield* readMediaFileHeader(sourcePath, file, IMAGE_DIMENSIONS_HEADER_BYTES),
      );
      if (
        dimensions === null ||
        Math.max(dimensions.width, dimensions.height) <= size ||
        dimensions.width * dimensions.height > MAX_INPUT_PIXELS
      )
        return null;

      const bytes = yield* readMediaFileHeader(sourcePath, file, Number(file.info.size));
      const encoded = yield* encodeDerivative(bytes, size);
      if (encoded === null) return null;
      const current = yield* statMediaFile(sourcePath, file);
      if (mediaFileRevision(current) !== revision) return null;

      yield* Effect.gen(function* () {
        yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const pending = yield* fileSystem.makeTempFileScoped({ directory });
        yield* fileSystem.writeFile(pending, encoded);
        yield* fileSystem.rename(pending, cachePath);
      }).pipe(Effect.scoped, Effect.ignore);
      return encoded;
    }),
  );
});
