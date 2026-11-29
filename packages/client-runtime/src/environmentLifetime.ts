import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

export interface EnvironmentLifetimeCopy {
  /** A one- or two-word badge. */
  readonly label: string;
  /** Where the server runs and what stops it. */
  readonly description: string;
}

type LifetimeDescriptor = Pick<ExecutionEnvironmentDescriptor, "executionLifetime" | "platform">;

export function environmentLifetimeDescriptor(
  live: LifetimeDescriptor | null | undefined,
  prepared: LifetimeDescriptor | null | undefined,
): LifetimeDescriptor | null {
  // Older SSH launchers can report a managed server as standalone or omit its lifetime.
  if (prepared?.executionLifetime === "ssh-client") {
    if (live?.executionLifetime === undefined || live.executionLifetime === "standalone") {
      return prepared;
    }
  }
  return live ?? prepared ?? null;
}

function platformName(platform: ExecutionEnvironmentDescriptor["platform"]): string | null {
  const os =
    platform.os === "darwin"
      ? "macOS"
      : platform.os === "linux"
        ? "Linux"
        : platform.os === "windows"
          ? "Windows"
          : null;
  if (os === null) return null;
  return platform.arch === "other" ? os : `${os} ${platform.arch}`;
}

/** Null for servers older than the lifetime field, which say nothing about it. */
export function environmentLifetimeCopy(
  descriptor: LifetimeDescriptor | null,
  resolve: MFunctionType = mFallback,
): EnvironmentLifetimeCopy | null {
  const lifetime = descriptor?.executionLifetime;
  if (descriptor === null || lifetime === undefined) return null;
  const platform = platformName(descriptor.platform) ?? resolve(msg("an unknown system"));
  switch (lifetime) {
    case "boot-service":
      return {
        label: resolve(msg("Persistent", { $context: "server lifetime badge" })),
        description: resolve(
          msg(
            "Runs as a service on {platform}. It keeps running when this device disconnects and restarts with the machine.",
            { platform },
          ),
        ),
      };
    case "ssh-client":
      return {
        label: resolve(msg("Client-owned", { $context: "server lifetime badge" })),
        description: resolve(
          msg(
            "A desktop started this server on {platform} over SSH. Closing the owning connection can stop it.",
            { platform },
          ),
        ),
      };
    case "desktop-app":
      return {
        label: resolve(msg("Desktop app", { $context: "server lifetime badge" })),
        description: resolve(
          msg("The desktop app started this server on {platform}. It stops when that app quits.", {
            platform,
          }),
        ),
      };
    case "standalone":
      return {
        label: resolve(msg("Manual", { $context: "server lifetime badge" })),
        description: resolve(
          msg(
            "Runs independently on {platform}. Disconnecting this device does not stop it. T3 Code does not restart it.",
            { platform },
          ),
        ),
      };
    default:
      return null;
  }
}
