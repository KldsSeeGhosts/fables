import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const homeDirectory = import.meta.dirname;
const duetHomeChromeSource = NodeFS.readFileSync(
  NodePath.join(homeDirectory, "DuetHomeChrome.tsx"),
  "utf8",
);
const stackSource = NodeFS.readFileSync(
  NodePath.resolve(homeDirectory, "..", "..", "Stack.tsx"),
  "utf8",
);

function settingsEnvironmentsRouteTitle(): string {
  const title = /SettingsEnvironments:\s*msg\("([^"]+)"\)/.exec(stackSource)?.[1];
  if (title === undefined)
    throw new Error("SettingsEnvironments route title not found in Stack.tsx");
  return title;
}

// Labels sit next to the handler that opens SettingsEnvironments, so read the
// gt literal that precedes each such handler instead of matching fixed lines.
function duetLabelsOpeningSettingsEnvironments(): string[] {
  const literals = [...duetHomeChromeSource.matchAll(/gt`([^`]+)`/g)];
  return literals.flatMap((match, index) => {
    const label = match[1];
    if (label === undefined) return [];
    const start = match.index;
    const next = literals[index + 1]?.index ?? duetHomeChromeSource.length;
    const nearby = duetHomeChromeSource.slice(start, Math.min(start + 200, next));
    return nearby.includes("openMachines") || nearby.includes('"SettingsEnvironments"')
      ? [label]
      : [];
  });
}

describe("Duet home environments entry", () => {
  it("labels every entry that opens SettingsEnvironments with the route title", () => {
    const labels = duetLabelsOpeningSettingsEnvironments();
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(labels).toEqual(labels.map(() => settingsEnvironmentsRouteTitle()));
  });
});
