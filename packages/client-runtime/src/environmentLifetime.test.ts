import { describe, expect, it } from "vite-plus/test";

import { environmentLifetimeCopy, environmentLifetimeDescriptor } from "./environmentLifetime.ts";

const platform = { os: "linux", arch: "arm64" } as const;

describe("environmentLifetimeCopy", () => {
  it("tells a persistent service from an SSH-owned server and names the host", () => {
    expect(environmentLifetimeCopy({ executionLifetime: "boot-service", platform })).toEqual({
      label: "Persistent",
      description:
        "Runs as a service on Linux arm64. It keeps running when this device disconnects and restarts with the machine.",
    });
    expect(environmentLifetimeCopy({ executionLifetime: "ssh-client", platform })).toEqual({
      label: "Client-owned",
      description:
        "A desktop started this server on Linux arm64 over SSH. Closing the owning connection can stop it.",
    });
  });

  it("says nothing for servers that predate the lifetime field", () => {
    expect(environmentLifetimeCopy({ platform })).toBeNull();
    expect(environmentLifetimeCopy(null)).toBeNull();
  });

  it("uses the legacy SSH override without masking the live server's declared owner", () => {
    const ssh = { executionLifetime: "ssh-client", platform } as const;
    const service = { executionLifetime: "boot-service", platform } as const;
    const manual = { executionLifetime: "standalone", platform } as const;

    expect(environmentLifetimeDescriptor(service, ssh)).toBe(service);
    expect(environmentLifetimeDescriptor(service, service)).toBe(service);
    expect(environmentLifetimeDescriptor(manual, ssh)).toBe(ssh);
    expect(environmentLifetimeDescriptor({ platform }, ssh)).toBe(ssh);
    expect(environmentLifetimeDescriptor(manual, { platform })).toBe(manual);
  });
});
