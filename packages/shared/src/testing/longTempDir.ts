// oxlint-disable effecttsgo/node-builtin-import -- runs once at test setup, outside any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as HostProcess from "../HostProcess.ts";

// Match the paths reported by child processes when macOS uses /var or Windows uses 8.3 names.
const platform = HostProcess.Platform.defaultValue();
if (platform === "darwin" || platform === "win32") {
  try {
    const canonical = NodeFS.realpathSync.native(NodeOS.tmpdir());
    if (platform === "darwin") {
      process.env.TMPDIR = canonical;
    } else {
      process.env.TEMP = canonical;
      process.env.TMP = canonical;
    }
  } catch {}
}
