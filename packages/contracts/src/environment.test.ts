import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentDescriptor, RepositoryIdentityLocator } from "./environment.ts";

const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
const encodeDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor);
const encodeLocator = Schema.encodeUnknownSync(RepositoryIdentityLocator);
const decodeLocator = Schema.decodeUnknownSync(RepositoryIdentityLocator);

const descriptor = {
  environmentId: "environment-1",
  label: "Local",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.32",
  capabilities: { repositoryIdentity: true },
} as const;

describe("ExecutionEnvironmentDescriptor", () => {
  it("negotiates fleet verification additively with a 0.2.17 descriptor", () => {
    const legacy = {
      ...descriptor,
      serverVersion: "0.2.17",
      platform: { os: "linux", arch: "x64" },
    };
    expect(decodeDescriptor(legacy).platform.wsl).toBeUndefined();
    expect(decodeDescriptor(legacy).capabilities.fleetProjectOwnership).toBeUndefined();
    const upgraded = decodeDescriptor({
      ...legacy,
      platform: { ...legacy.platform, wsl: true },
      capabilities: { ...legacy.capabilities, fleetProjectOwnership: true },
    });
    expect(upgraded.platform.wsl).toBe(true);
    expect(upgraded.capabilities.fleetProjectOwnership).toBe(true);
    const legacyDecoder = Schema.decodeUnknownSync(
      ExecutionEnvironmentDescriptor.mapFields(({ platform, capabilities, ...fields }) => ({
        ...fields,
        platform: platform.mapFields(({ wsl: _wsl, ...platform }) => platform),
        capabilities: capabilities.mapFields(
          ({ fleetProjectOwnership: _fleet, ...capabilities }) => capabilities,
        ),
      })),
    );
    expect(legacyDecoder(encodeDescriptor(upgraded))).toEqual(legacy);
  });

  it("decodes old, recognized and future manual installation descriptors", () => {
    expect(decodeDescriptor(descriptor).capabilities.serverInstallation).toBeUndefined();
    for (const installation of [
      { kind: "npx" },
      { kind: "npm-global", prefix: "/opt/node" },
      { kind: "t3-launcher", launcher: "/opt/bin/t3", baseDir: "/data/t3" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toEqual(installation);
    }
    const spaced = { kind: "t3-launcher", launcher: "/opt/bin/t3 ", baseDir: " /data/t3 " };
    expect(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, serverInstallation: spaced },
      }).capabilities.serverInstallation,
    ).toEqual(spaced);
    for (const installation of [
      { kind: "future-manager" },
      { kind: "npm-global" },
      { kind: "t3-launcher", launcher: "t3" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toBeUndefined();
    }
  });
  it("decodes execution lifetime and keeps it absent for older servers", () => {
    expect(decodeDescriptor(descriptor).executionLifetime).toBeUndefined();
    expect(
      decodeDescriptor({ ...descriptor, executionLifetime: "future-launcher" }),
    ).not.toHaveProperty("executionLifetime");
    for (const executionLifetime of ["boot-service", "desktop-app", "ssh-client", "standalone"]) {
      expect(decodeDescriptor({ ...descriptor, executionLifetime }).executionLifetime).toBe(
        executionLifetime,
      );
    }
  });
});

describe("RepositoryIdentityLocator", () => {
  it.each(["\u00a0", "contrib\u00a0"])("keeps Git remote name %j intact", (remoteName) => {
    const locator = { source: "git-remote", remoteName, remoteUrl: "https://github.com/a/b.git" };
    expect(encodeLocator(locator)).toEqual(locator);
    expect(decodeLocator(locator)).toEqual(locator);
  });
});
