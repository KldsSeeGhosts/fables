import { CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    children: ReactNode;
    accessibilityLabel: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));

const state = vi.hoisted(() => ({
  capability: true as boolean | undefined,
  canRead: true,
  phase: "connected",
  nowMs: Date.parse("2026-11-29T10:10:30.000Z"),
  snapshot: null as unknown,
  linked: new Map<string, string>(),
  destinationConnected: false,
  subscriptions: [] as unknown[],
  openThread: vi.fn(),
  openLinkedRead: vi.fn(),
}));

vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => state.nowMs }));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { captains: true, captainScratchLineage: state.capability } },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => state.canRead }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    presentationById: new Map<string, unknown>([
      ["environment", { connection: { phase: state.phase } }],
      [
        "studio",
        { connection: { phase: state.destinationConnected ? "connected" : "disconnected" } },
      ],
    ]),
  }),
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => state.linked }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    captainsLive: () => "captains",
    captainScratchLineageLive: (target: unknown) => {
      state.subscriptions.push(target);
      return "scratch";
    },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => {
    const data =
      atom === "captains"
        ? {
            captains: [
              {
                id: "duet",
                primaryThreadId: "captain:duet:1",
                earlierThreadIds: ["captain:duet:0"],
              },
            ],
          }
        : atom === "scratch"
          ? state.snapshot
          : null;
    return { data, isSuccess: data !== null, isPending: false };
  },
}));
vi.mock("./captainSheetSupport", () => ({ useOpenThreadFromSheet: () => state.openThread }));
vi.mock("../threads/useOpenLinkedThread", () => ({
  useOpenLinkedThreadRead: () => state.openLinkedRead,
}));
vi.mock("../threads/useOpenDuetSolo", () => ({ useOpenDuetSolo: () => () => false }));

import { CaptainScratchLineageSection } from "./CaptainScratchLineageSection";
import { useCaptainScratchLineage } from "./useCaptainScratchLineage";

function Section(props: { readonly conversationThreadId: ThreadId }) {
  const rows = useCaptainScratchLineage(environmentId, props.conversationThreadId);
  return (
    <CaptainScratchLineageSection
      environmentId={environmentId}
      conversationThreadId={props.conversationThreadId}
      rows={rows}
      isDuet
    />
  );
}

const environmentId = EnvironmentId.make("environment");
const conversation = ThreadId.make("captain:duet:1");

const entry = (
  title: string,
  status: string,
  options: { conversationThreadId?: string; statusAvailable?: boolean } = {},
) => ({
  origin: {
    environmentId,
    captainId: CaptainId.make("duet"),
    kind: "duet",
    threadId: options.conversationThreadId ?? conversation,
  },
  destination: {
    environmentId: EnvironmentId.make("studio"),
    label: "Mac Studio",
    threadId: ThreadId.make(`scratch-${title}`),
    projectId: "scratch",
    link: "",
  },
  state: { title, status, archived: false, pendingRequestKind: null },
  acceptedAt: "2026-11-29T10:00:00.000Z",
  lastConfirmedAt: "2026-11-29T10:00:00.000Z",
  statusAvailable: options.statusAvailable ?? true,
});

function setup() {
  state.capability = true;
  state.canRead = true;
  state.phase = "connected";
  state.snapshot = null;
  state.linked = new Map();
  state.destinationConnected = false;
  state.subscriptions = [];
  state.openThread.mockReset();
  state.openLinkedRead.mockReset();
}

async function mount(threadId: ThreadId = conversation) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (id: ThreadId) => act(() => root.render(<Section conversationThreadId={id} />));
  await render(threadId);
  return {
    rerender: render,
    labels: () => Array.from(container.querySelectorAll("button"), (button) => button.ariaLabel),
    button: (name: string) =>
      Array.from(container.querySelectorAll("button")).find((button) =>
        button.ariaLabel?.startsWith(name),
      )!,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

it("lists accepted Scratch work for the displayed conversation with its destination and status", async () => {
  setup();
  state.snapshot = {
    entries: [
      entry("Profile", "running"),
      entry("Before reset", "completed", { conversationThreadId: "captain:duet:0" }),
    ],
  };
  await using view = await mount();
  expect(state.subscriptions).toEqual([
    {
      environmentId,
      input: { captainId: "duet", conversationThreadId: conversation },
    },
  ]);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working"]);
});

it("keeps the last known status and confirmation time offline and through a reconnect", async () => {
  setup();
  state.snapshot = { entries: [entry("Profile", "running")] };
  await using view = await mount();
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working"]);

  state.phase = "disconnected";
  await view.rerender(conversation);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working · Last confirmed 10m ago"]);

  state.phase = "connected";
  await view.rerender(conversation);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working · Last confirmed 10m ago"]);

  state.snapshot = { entries: [entry("Profile", "completed")] };
  await view.rerender(conversation);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Done"]);
});

it("shows nothing without the capability or read access", async () => {
  setup();
  state.snapshot = { entries: [entry("Profile", "running")] };
  state.capability = undefined;
  await using view = await mount();
  expect(view.labels()).toEqual([]);
  state.capability = true;
  state.canRead = false;
  await view.rerender(conversation);
  expect(view.labels()).toEqual([]);
  expect(state.subscriptions).toEqual([]);
});

it("opens a connected destination directly and an unconnected linked one read-only", async () => {
  setup();
  state.snapshot = { entries: [entry("Profile", "running"), entry("Old", "deleted")] };
  state.destinationConnected = true;
  state.linked = new Map([["studio", "Mac Studio"]]);
  await using view = await mount();
  await act(() => view.button("Profile").click());
  expect(state.openThread).toHaveBeenCalledWith("studio", "scratch-Profile");
  expect(view.button("Old").disabled).toBe(true);

  state.destinationConnected = false;
  await view.rerender(conversation);
  await act(() => view.button("Profile").click());
  expect(state.openLinkedRead).toHaveBeenCalledWith(
    { environmentId: "studio", threadId: "scratch-Profile" },
    { viaEnvironmentId: environmentId, label: "Mac Studio" },
    "Profile",
    { replace: true, source: { environmentId: "environment", threadId: conversation } },
  );
});

it("lists an earlier conversation's own entries after a reset and swaps rows on switching", async () => {
  setup();
  const earlier = ThreadId.make("captain:duet:0");
  state.snapshot = {
    entries: [
      entry("Profile", "running"),
      entry("Before reset", "completed", { conversationThreadId: earlier }),
    ],
  };
  await using view = await mount(earlier);
  expect(state.subscriptions.at(-1)).toEqual({
    environmentId,
    input: { captainId: "duet", conversationThreadId: earlier },
  });
  expect(view.labels()).toEqual(["Before reset, Mac Studio · Done"]);

  await view.rerender(conversation);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working"]);
  await view.rerender(earlier);
  expect(view.labels()).toEqual(["Before reset, Mac Studio · Done"]);
});

it("does not carry one conversation's offline snapshot into another's live rows", async () => {
  setup();
  const earlier = ThreadId.make("captain:duet:0");
  const held = {
    entries: [
      entry("Profile", "running"),
      entry("Before reset", "completed", { conversationThreadId: earlier }),
    ],
  };
  state.snapshot = held;
  state.phase = "disconnected";
  await using view = await mount(conversation);
  expect(view.labels()).toEqual(["Profile, Mac Studio · Working · Last confirmed 10m ago"]);

  state.phase = "connected";
  await view.rerender(earlier);
  expect(view.labels()).toEqual(["Before reset, Mac Studio · Done"]);
});

it("lists nothing for a conversation no Captain owns", async () => {
  setup();
  state.snapshot = { entries: [entry("Profile", "running")] };
  await using view = await mount(ThreadId.make("captain:other:0"));
  expect(view.labels()).toEqual([]);
  expect(state.subscriptions).toEqual([]);
});
