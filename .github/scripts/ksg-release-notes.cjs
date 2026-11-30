const { execFileSync, spawnSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { compareSemverVersions } = require("../../packages/shared/src/semver.ts");
const { PLAIN_RELEASE_TAG } = require("./ksg-release-version.cjs");

const UPSTREAM_REPOSITORY = "pingdotgg/t3code";
const NIGHTLY_TAG = /^v(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})\.([1-9]\d*)$/;

function parseTag(tag) {
  const match = NIGHTLY_TAG.exec(tag);
  if (!match) throw new Error(`Invalid nightly tag: ${tag}`);
  const parts = match.slice(1).map(Number);
  if (!parts.every(Number.isSafeInteger)) throw new Error(`Invalid nightly tag: ${tag}`);
  return parts;
}

function upstreamTagFromFork(tag) {
  const version = parseTag(tag);
  const run = version[4];
  if (run < 101 || run % 100 === 0) throw new Error(`Invalid KSG release tag: ${tag}`);
  return tag.slice(0, tag.lastIndexOf(".") + 1) + Math.floor(run / 100);
}

function isForkTag(tag) {
  return PLAIN_RELEASE_TAG.test(tag) || NIGHTLY_TAG.test(tag);
}

function includedUpstreamLine(tag) {
  return `- Includes upstream T3 Code [${tag}](https://github.com/${UPSTREAM_REPOSITORY}/releases/tag/${tag}).`;
}

function publishedUpstreamTag(release) {
  if (NIGHTLY_TAG.test(release.tag_name)) return upstreamTagFromFork(release.tag_name);
  const lines = (release.body ?? "").split(/\r?\n/);
  for (const line of lines) {
    const tag = /^- Includes upstream T3 Code \[([^\]]+)\]/.exec(line)?.[1];
    if (tag && NIGHTLY_TAG.test(tag) && line === includedUpstreamLine(tag)) return tag;
  }
  throw new Error(`Missing included upstream nightly in release notes for ${release.tag_name}.`);
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
}

function isAncestor(tag, ref, cwd) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", tag, ref], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error(`Cannot resolve release ancestry for ${tag}: ${result.stderr.trim()}`);
}

function previousRelease(releases, tag, ref, cwd) {
  return releases
    .filter(
      (release) =>
        !release.draft &&
        release.published_at &&
        /^(?:Fables|KSG Code) /.test(release.name ?? "") &&
        isForkTag(release.tag_name) &&
        compareSemverVersions(release.tag_name, tag) < 0,
    )
    .toSorted((left, right) => compareSemverVersions(right.tag_name, left.tag_name))
    .find((release) => isAncestor(release.tag_name, ref, cwd));
}

function commitsSince(ref, exclusions, cwd) {
  const output = git(
    ["log", "--no-merges", "--reverse", "-z", "--format=%H%x00%s", ref, "--not", ...exclusions],
    cwd,
  );
  if (!output) return [];
  const fields = output.split("\0");
  const commits = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    commits.push({ sha: fields[index], subject: fields[index + 1] });
  }
  return commits;
}

function changeBullet(commit, repository) {
  const conventional = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/i.exec(commit.subject);
  const type = conventional?.[1]?.toLowerCase();
  if (type && ["docs", "test", "style"].includes(type)) return null;
  const labels = { feat: "Feature", fix: "Fix", perf: "Performance", revert: "Revert" };
  const label = conventional?.[0].includes("!:")
    ? "Breaking change"
    : Object.hasOwn(labels, type)
      ? labels[type]
      : undefined;
  const scope = conventional?.[2];
  const description = conventional
    ? `${scope ? `${scope}: ` : ""}${conventional[3]}`
    : commit.subject;
  // Commit subjects are untrusted Markdown, including subjects imported from upstream.
  const text = description.replace(/[\\`*_[\]<>]/g, "\\$&");
  return `- ${label ? `${label}: ` : ""}${text} ([${commit.sha.slice(0, 7)}](https://github.com/${repository}/commit/${commit.sha}))`;
}

// GitHub rejects release bodies over 125,000 characters; a large upstream sync alone can exceed it.
const UPSTREAM_CHANGES_BUDGET = 60_000;

function capUpstreamChanges(changes, budget = UPSTREAM_CHANGES_BUDGET) {
  const kept = [];
  let size = 0;
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    size += changes[index].length + 1;
    if (size > budget) break;
    kept.unshift(changes[index]);
  }
  const omitted = changes.length - kept.length;
  if (omitted === 0) return kept;
  return [
    `- And ${omitted} earlier upstream ${omitted === 1 ? "change" : "changes"}; see the upstream comparison below.`,
    ...kept,
  ];
}

function generateReleaseNotes({ releases, repository, tag, upstreamTag, ref = "HEAD", cwd }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("Invalid release repository.");
  if (!isForkTag(tag)) throw new Error(`Invalid Fables release tag: ${tag}`);
  parseTag(upstreamTag);
  if (NIGHTLY_TAG.test(tag) && upstreamTagFromFork(tag) !== upstreamTag) {
    throw new Error("KSG version does not match the included upstream nightly.");
  }
  const upstreamRef = `refs/tags/upstream/${upstreamTag}`;
  if (!isAncestor(upstreamRef, ref, cwd)) {
    throw new Error("Included upstream nightly is not contained in the release commit.");
  }
  const previous = previousRelease(releases, tag, ref, cwd);
  const previousUpstream = previous ? publishedUpstreamTag(previous) : undefined;
  const forkCommits = commitsSince(
    ref,
    [upstreamRef, ...(previous ? [previous.tag_name] : [])],
    cwd,
  );
  const notes = [
    "## What's changed",
    "",
    "### Upstream T3 Code",
    "",
    includedUpstreamLine(upstreamTag),
  ];

  if (previousUpstream && previousUpstream !== upstreamTag) {
    const previousUpstreamRef = `refs/tags/upstream/${previousUpstream}`;
    if (!isAncestor(previousUpstreamRef, upstreamRef, cwd)) {
      throw new Error("Upstream baseline moved backwards or diverged.");
    }
    const changes = commitsSince(upstreamRef, [previousUpstreamRef], cwd)
      .map((commit) => changeBullet(commit, UPSTREAM_REPOSITORY))
      .filter(Boolean);
    notes.push(
      ...capUpstreamChanges(changes),
      "",
      `[Compare: upstream changes](https://github.com/${UPSTREAM_REPOSITORY}/compare/${previousUpstream}...${upstreamTag})`,
    );
  }

  // The desktop popover prioritizes the last bullets, so keep KSG's changes last.
  const forkChanges = forkCommits.map((commit) => changeBullet(commit, repository)).filter(Boolean);
  notes.push("", "### Fables", "", ...forkChanges);
  if (forkChanges.length === 0) {
    notes.push(
      forkCommits.length > 0
        ? "- Documentation, test, or formatting changes only; no new KSG application changes."
        : previousUpstream === upstreamTag
          ? "- Rebuilt Fables; no new application changes."
          : "- No additional KSG-specific changes in this upstream update.",
    );
  }
  if (previous) {
    notes.push(
      "",
      `**Full Changelog**: https://github.com/${repository}/compare/${previous.tag_name}...${tag}`,
    );
  }
  return `${notes.join("\n")}\n`;
}

if (require.main === module) {
  const [outputPath] = process.argv.slice(2);
  if (!outputPath) throw new Error("Usage: node ksg-release-notes.cjs <output-path>");
  const releases = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        "--slurp",
        `repos/${process.env.GITHUB_REPOSITORY}/releases?per_page=100`,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ),
  ).flat();
  writeFileSync(
    outputPath,
    generateReleaseNotes({
      releases,
      repository: process.env.GITHUB_REPOSITORY,
      tag: process.env.TAG,
      upstreamTag: process.env.UPSTREAM_TAG,
      ref: process.env.GITHUB_SHA,
    }),
  );
}

module.exports = { capUpstreamChanges, generateReleaseNotes };
