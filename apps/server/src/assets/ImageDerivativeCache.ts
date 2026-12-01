import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

export const sweepImageDerivativeCache = Effect.fn("AssetAccess.sweepImageDerivativeCache")(
  function* (directory: string, nowMs: number) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    for (const name of entries) {
      if (!/^(?:[a-f0-9]{64}(?:\.original)?|pending-[a-zA-Z0-9]+)$/.test(name)) continue;
      const entry = path.join(directory, name);
      const info = yield* fs.stat(entry).pipe(Effect.orElseSucceed(() => null));
      if (
        info?.type === "File" &&
        Option.isSome(info.mtime) &&
        nowMs - info.mtime.value.getTime() >= RETENTION_MS
      ) {
        yield* fs.remove(entry).pipe(Effect.ignore);
      }
    }
  },
);
