import { CaptainId, EnvironmentId, ThreadId, RuntimeRequestId, RunId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children: ReactNode; accessibilityLabel: string; onPress?: () => void }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({}) }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));

const state = vi.hoisted(() => ({
  studioConnected: false,
  linked: new Map<string, string>(),
  navigate: vi.fn(),
  selectDetail: vi.fn(),
  openFromSheet: vi.fn(),
  openLinkedRead: vi.fn(),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => state.selectDetail,
}));
vi.mock("./captainSheetSupport", () => ({ useOpenThreadFromSheet: () => state.openFromSheet }));
vi.mock("../threads/useOpenLinkedThread", () => ({
  useOpenLinkedThreadRead: () => state.openLinkedRead,
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    presentationById: new Map<string, unknown>([
      ["home", { connection: { phase: "connected" }, entry: { target: { label: "Home" } } }],
      [
        "studio",
        {
          connection: { phase: state.studioConnected ? "connected" : "disconnected" },
          entry: { target: { label: "Mac Studio" } },
        },
      ],
    ]),
  }),
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => state.linked }));

import { DuetNeedsYouSection } from "./DuetNeedsYouSection";
import type { DuetNeedsYouEntry } from "./duetNavigation";

const home = EnvironmentId.make("home");
const studio = EnvironmentId.make("studio");
const linkedOnly = EnvironmentId.make("linked-only");
const request = (title: string, threadEnvironmentId: EnvironmentId, requestId: string | null) =>
  ({
    kind: "approval",
    key: title,
    title,
    environmentId: home,
    captainId: CaptainId.make("duet"),
    threadRef: { environmentId: threadEnvironmentId, threadId: ThreadId.make(title) },
    requestId,
    updatedAt: "2026-11-29T10:00:00.000Z",
  }) satisfies DuetNeedsYouEntry;

async function mount(props: {
  readonly entries: ReadonlyArray<DuetNeedsYouEntry>;
  readonly partial?: boolean;
}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <DuetNeedsYouSection
        entries={props.entries}
        duetName={() => undefined}
        {...(props.partial ? { partial: true } : {})}
      />,
    ),
  );
  return {
    text: () => container.textContent,
    press: (name: string) =>
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.ariaLabel?.startsWith(name))!
          .click(),
      ),
    async [Symbol.asyncDispose]() {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

it("opens the exact request in its thread from the inbox", async () => {
  const entries = [request("Second", home, "request-2"), request("First", home, "request-1")];
  await using view = await mount({ entries });
  await view.press("Second");
  expect(state.openFromSheet).toHaveBeenCalledWith(home, "Second", "request-2");
});

it("opens a worker reachable only through the Duet host as a linked read", async () => {
  state.linked = new Map([["studio", "Mac Studio"]]);
  const decisionTarget = {
    environmentId: studio,
    threadId: ThreadId.make("Patch"),
    requestId: RuntimeRequestId.make("studio-approval"),
    runId: RunId.make("run"),
    revision: "a".repeat(64),
  };
  await using view = await mount({
    entries: [{ ...request("Patch", studio, "studio-approval"), decisionTarget }],
  });
  await view.press("Patch");
  expect(state.openLinkedRead).toHaveBeenCalledWith(
    { environmentId: studio, threadId: "Patch" },
    { viaEnvironmentId: home, label: "Mac Studio" },
    "Patch",
    { replace: true, requestId: "studio-approval", decisionTarget },
  );
  expect(state.selectDetail).not.toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ threadId: "Patch" }) }),
  );
  const sourceThreadId = ThreadId.make("earlier-duet");
  await using source = await mount({
    entries: [{ ...request("Patch", studio, "studio-approval"), sourceThreadId, decisionTarget }],
  });
  await source.press("Patch");
  expect(state.openFromSheet).toHaveBeenCalledWith(home, sourceThreadId, null);
});

it("can open an unpaired worker before link names load", async () => {
  state.linked = new Map();
  await using view = await mount({ entries: [request("Review", linkedOnly, "worker-approval")] });
  await view.press("Review");
  expect(state.openLinkedRead).toHaveBeenCalledWith(
    { environmentId: linkedOnly, threadId: "Review" },
    { viaEnvironmentId: home, label: linkedOnly },
    "Review",
    { replace: true, requestId: "worker-approval" },
  );
});

it("does not claim the inbox is empty while older results are available", async () => {
  await using view = await mount({ entries: [], partial: true });
  expect(view.text()).not.toContain("Nothing is waiting on you.");
});

it("opens a result awaiting review in its Duet's tasks", async () => {
  await using view = await mount({
    entries: [
      {
        kind: "review",
        key: "review:card",
        cardKey: "card",
        title: "Shipped fix",
        environmentId: home,
        captainId: CaptainId.make("duet"),
        updatedAt: "2026-11-29T10:00:00.000Z",
      },
    ],
  });
  await view.press("Shipped fix");
  expect(state.navigate).toHaveBeenCalledWith("CaptainTasks", {
    environmentId: "home",
    captainId: "duet",
    assignmentCardKey: "card",
  });
});
