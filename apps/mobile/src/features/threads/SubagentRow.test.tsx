import { DateTime } from "effect";
import type { EnvironmentId, OrchestrationV2Subagent } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
  useNavigation: () => ({ dispatch: () => undefined }),
  StackActions: { push: () => undefined },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => undefined }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => null },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { threadAtom: () => null },
}));
// This app has no connection of its own to the Solo's machine, and the host offers no link.
vi.mock("../../state/linkedThread", () => ({
  useLinkedThreadReach: () => ({ ownConnection: () => undefined, isLinked: () => false }),
}));
vi.mock("./work-log-layout", () => ({
  WorkLogBlock: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
vi.mock("./thread-inspector-navigation", () => ({ useOpenThreadInspector: () => () => false }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => () => undefined }));
vi.mock("./useOpenDuetSolo", () => ({ useOpenDuetSolo: () => () => false }));

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel: string;
  }) => createElement("button", { "aria-label": accessibilityLabel }, children),
  View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: () => null,
  ProviderInstanceIcon: () => null,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useProject: () => null,
  useQuietThreadShell: () => null,
  useServerConfigs: () => new Map(),
  useThreadShell: () => null,
}));
vi.mock("../captains/useDuetTokens", () => ({
  useDuetTokens: () =>
    new Proxy({}, { get: (_target, key) => (typeof key === "string" ? `#${key}` : undefined) }),
}));
vi.mock("../captains/SoloMoon", () => ({
  SoloMoon: (props: { size: number; state: { phase: string } }) =>
    createElement("solo-moon", { "data-size": props.size, "data-phase": props.state.phase }),
}));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));

import { SubagentRow } from "./SubagentRow";
import { ThreadSubagentGroup } from "./thread-subagent-group";

const started = DateTime.makeUnsafe("2026-12-05T10:00:00.000Z");
const subagent = {
  threadId: "parent",
  childThreadId: null,
  model: "gpt-6.2-sol",
  driver: "codex",
  providerInstanceId: "codex",
  title: "Inspect the nightly",
  prompt: "",
  status: "completed",
  result: null,
  startedAt: started,
  completedAt: DateTime.add(started, { minutes: 4, seconds: 10 }),
} as unknown as OrchestrationV2Subagent;

it("lays a Duet Solo out as a card: title over Solo, provider, model and time", () => {
  const html = renderToStaticMarkup(
    <SubagentRow
      environmentId={"env" as EnvironmentId}
      subagent={subagent}
      duetLayout
      elapsed={null}
      onOpen={() => undefined}
    />,
  );
  expect(html).toContain('aria-label="Inspect the nightly, Done. Open Solo"');
  expect(html).toContain('data-size="40" data-phase="done"');
  expect(html).toMatch(
    /<span>Inspect the nightly<\/span><span>Solo · Codex · [^<]+ · 4m 10s<\/span>/,
  );
  expect(html).toContain("<span>Done</span>");
});

it("shows a remote Solo's host-reported state with its machine first, though this app cannot reach it", () => {
  const remoteSolo = (id: string, title: string, status: OrchestrationV2Subagent["status"]) => ({
    projectedItem: {
      item: {
        ...subagent,
        id,
        type: "subagent",
        subagentId: id,
        title,
        status,
        startedAt: status === "pending" ? null : started,
        completedAt: status === "running" || status === "pending" ? null : subagent.completedAt,
        remoteChild: { environmentId: "forge", threadId: `forge-${id}`, label: "Forge" },
      },
    },
  });
  const html = renderToStaticMarkup(
    <ThreadSubagentGroup
      duetLayout
      entry={
        {
          type: "activity-group",
          id: "solos",
          createdAt: "2026-12-05T10:00:00.000Z",
          runId: null,
          activities: [
            remoteSolo("running", "Fix flaky checkout test", "running"),
            remoteSolo("queued", "Draft release notes", "pending"),
            remoteSolo("failed", "Rotate the token", "failed"),
          ],
        } as never
      }
      environmentId={"studio" as EnvironmentId}
      onToggle={() => undefined}
    />,
  );
  // Before, every row here read "Offline" because this app had no connection to Forge.
  expect(html).not.toContain("Offline");
  expect(html).toContain('aria-label="Fix flaky checkout test on Forge, Working. Open Solo"');
  expect(html).toContain('aria-label="Draft release notes on Forge, Queued. Open Solo"');
  expect(html).toContain('aria-label="Rotate the token on Forge, Failed. Open Solo"');
  expect(html).toContain("<span>Fix flaky checkout test</span><span>Forge</span>");
  expect(html).toContain("<span>Rotate the token</span><span>Forge · 4m 10s</span>");
  expect(html).toContain('data-phase="queued"');
});
