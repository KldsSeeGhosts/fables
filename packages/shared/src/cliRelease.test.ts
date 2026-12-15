import { describe, expect, it } from "vite-plus/test";

import { compareSemverVersions } from "./semver.ts";

import {
  cliArchiveFileName,
  cliArchiveTarCommand,
  cliReleaseDownloadBaseUrl,
  cliReleaseIndexPageUrl,
  crossesReleaseTrack,
  desktopDownloadPage,
  newestCliReleaseVersion,
  parseChecksums,
} from "./cliRelease.ts";

describe("cliRelease", () => {
  it("opens Fables releases for manual desktop downloads", () => {
    expect(desktopDownloadPage("latest")).toBe("https://github.com/KldsSeeGhosts/fables/releases");
    expect(desktopDownloadPage("nightly")).toBe("https://github.com/KldsSeeGhosts/fables/releases");
  });

  it("resolves download URLs under the tagged release, honoring a mirror", () => {
    expect(cliReleaseDownloadBaseUrl("1.2.3")).toBe(
      "https://github.com/KldsSeeGhosts/fables/releases/download/v1.2.3",
    );
    expect(cliReleaseDownloadBaseUrl("1.2.3", "https://mirror.example/t3/")).toBe(
      "https://mirror.example/t3/v1.2.3",
    );
  });

  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "preview", { includeDrafts: true })).toBe(
      "1.2.4-preview.20260912.9",
    );
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
  });

  it("resolves published plain versions for CLI updates and archive downloads", () => {
    const current = "0.1.13-nightly.20261126.530501";
    expect(compareSemverVersions("0.2.0", current)).toBeGreaterThan(0);
    expect(crossesReleaseTrack("0.2.0", "0.2.1")).toBe(false);
    expect(
      newestCliReleaseVersion(
        [
          { tag_name: `v${current}` },
          { tag_name: "v0.2.0" },
          { tag_name: "v0.2.1" },
          { tag_name: "v0.2.2-beta.1" },
          { tag_name: "v0.2.3", draft: true },
        ],
        "stable",
      ),
    ).toBe("0.2.1");
    expect(cliArchiveFileName("0.2.0", "linux-x64")).toBe("t3-0.2.0-linux-x64.tar.gz");
    expect(cliArchiveFileName("0.2.0", "win32-x64")).toBe("t3-0.2.0-win32-x64.zip");
  });

  it("pages through the release index at the largest page GitHub allows", () => {
    expect(cliReleaseIndexPageUrl(1)).toBe(
      "https://api.github.com/repos/KldsSeeGhosts/fables/releases?per_page=100&page=1",
    );
    expect(cliReleaseIndexPageUrl(3)).toContain("page=3");
  });
});
