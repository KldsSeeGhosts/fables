import { DateTime } from "effect";
import type { EnvironmentId, OrchestrationV2Subagent } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));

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
