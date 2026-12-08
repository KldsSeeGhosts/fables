import {
  CaptainId,
  EnvironmentId,
  ThreadId,
  type Captain,
  type CaptainPeerMessage,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// The source under test compiles Platform.OS for this platform, so the expectations branch the same way.
const isAndroid = vi.hoisted(() => process.env.T3_MOBILE_TEST_PLATFORM === "android");

const state = vi.hoisted(() => ({
  messages: [] as ReadonlyArray<CaptainPeerMessage>,
  navigate: vi.fn(),
  solos: { active: 0, needsInput: 0, working: 0 },
}));

const configAtom = vi.hoisted(() => ({}));

vi.mock("react-native", () => ({
  Platform: { OS: isAndroid ? "android" : "ios" },
  Keyboard: { dismiss: () => undefined },
  View: ({ children, style }: { children?: ReactNode; style?: unknown }) => (
    <div style={style as React.CSSProperties}>{children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === configAtom
      ? {
          environment: {
            label: "Mac Studio",
            capabilities: { captainPeerMessaging: true, serverBrowser: false },
          },
          availableEditors: [],
        }
      : undefined,
  useAtomSet: () => () => undefined,
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: state.navigate,
    goBack: () => undefined,
    isFocused: () => true,
  }),
  useIsFocused: () => true,
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => configAtom },
}));
vi.mock("../../state/shell", () => ({
  shellEnvironment: { openInEditor: Symbol("openInEditor") },
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../lib/appState", () => ({ useAppActive: () => true }));

vi.mock("../captains/captainPeerMailbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../captains/captainPeerMailbox")>();
  return { ...actual, useCaptainPeerMailbox: () => ({ data: { messages: state.messages } }) };
});

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: () => undefined, confirm: () => undefined }));
vi.mock("../../components/ui/useBarInset", () => ({ useBarInset: () => 44 }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: { trailing?: ReactNode }) => <div>{props.trailing}</div>,
}));
vi.mock("../../components/ui/Toolbar", () => ({
  Toolbar: Object.assign(({ children }: { children?: ReactNode }) => <div>{children}</div>, {
    Button: (props: { accessibilityLabel?: string; onPress?: () => void; tintColor?: string }) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        onClick={props.onPress}
        data-tint-color={props.tintColor}
      />
    ),
    Custom: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Spacer: () => null,
  }),
}));

vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));

vi.mock("../captains/DuetProfileChrome", () => ({
  duetProfileWorkspaceMenuAtom: () => ({}),
  DuetProfileRoundButton: (props: { label: string; onPress: () => void; content?: ReactNode }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress}>
      {props.content}
    </button>
  ),
}));
vi.mock("../captains/useDuetSolos", () => ({
  useDuetSoloCounts: () => state.solos,
}));
vi.mock("../captains/useDuetCrewOf", () => ({ useDuetCrewOf: () => null }));
vi.mock("../captains/useCaptainHeaderActions", () => ({
  useCaptainHeaderActions: () => ({ actions: [], current: false }),
}));
vi.mock("../captains/useDuetTokens", () => ({
  useDuetTokens: () => ({
    foreground: "rgb(0, 0, 0)",
    needsInput: "rgb(255, 0, 0)",
    needsInputText: "rgb(134, 98, 31)",
    badgeForeground: "rgb(255, 255, 255)",
  }),
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    toggleAuxiliaryPane: () => undefined,
    startNewTask: () => undefined,
  }),
  useWorkspacePaneState: () => ({ panes: { auxiliaryPaneVisible: false } }),
}));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => () => undefined,
}));

vi.mock("./DuetConversationHero", () => ({ DuetConversationHero: () => null }));
vi.mock("./ThreadGitControls", () => ({
  useThreadGitMenuDefinition: () => null,
  threadTerminalMenu: () => null,
}));

import { ThreadHeader } from "./ThreadHeader";
import type { ThreadGitControlsProps } from "./ThreadGitControls";

const environmentId = EnvironmentId.make("duet-env");
const threadId = ThreadId.make("captain:duet:1");
const captain: Captain = {
  id: CaptainId.make("duet-1"),
  name: "Duet 1",
  role: "",
  instructions: "",
  avatar: { preset: "circle", color: "blue" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: false,
  kind: "duet",
  primaryThreadId: threadId,
  earlierThreadIds: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  archivedAt: null,
};
const gitControls = { environmentId: "duet-env" } as ThreadGitControlsProps;

function incomingHandoff(id: string): CaptainPeerMessage {
  return {
    id,
    status: "delivered",
    sourceEnvironmentId: EnvironmentId.make("remote"),
    sourceThreadId: ThreadId.make("captain:scout:0"),
    sourceTitle: "Scout",
    sourceEnvironmentLabel: "Linux box",
    origin: "peer-mail",
    recipientEnvironmentId: environmentId,
    recipientThreadId: threadId,
    recipientCaptainId: captain.id,
    recipientName: captain.name,
    intent: "handoff",
    text: "Take over the release checklist.",
    createdAt: "2026-12-01T20:00:00.000Z",
  };
}

function setup(messages: ReadonlyArray<CaptainPeerMessage>, solos?: typeof state.solos) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.messages = messages;
  state.solos = solos ?? { active: 0, needsInput: 0, working: 0 };
  state.navigate.mockReset();
}

async function mountHeader() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <ThreadHeader
        title={captain.name}
        subtitle=""
        gitControls={gitControls}
        hasThreadCwd={false}
        cwd={null}
        inspectorMode={null}
        onOpenFilesInspector={() => undefined}
        conversationCaptain={captain}
        thread={{ environmentId, threadId }}
      />,
    ),
  );
  return {
    text: () => container.textContent ?? "",
    labels: () =>
      Array.from(container.querySelectorAll("button")).flatMap((button) => [
        button.textContent ?? "",
        button.getAttribute("aria-label") ?? "",
      ]),
    unreadDots: () =>
      Array.from(container.querySelectorAll("div")).filter(
        (element) => element.style.backgroundColor === "rgb(255, 0, 0)",
      ),
    profileTint: () =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => (button.getAttribute("aria-label") ?? "").includes("profile"))
        ?.getAttribute("data-tint-color") ?? null,
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("marks unread handoffs with an Android dot and an iOS toolbar tint", async () => {
  setup([incomingHandoff("a"), incomingHandoff("b")]);
  await using view = await mountHeader();

  expect(view.labels().some((label) => label.includes("Inbox"))).toBe(false);
  expect(view.labels()).toContain("Duet 1 profile, 2 unread handoffs");
  // The Android trailing row draws an 8pt dot; iOS has no badge slot, so the toolbar button takes the tint.
  expect(view.unreadDots()).toHaveLength(isAndroid ? 1 : 0);
  expect(view.profileTint()).toBe(isAndroid ? null : "rgb(134, 98, 31)");
});

it("announces a single unread handoff in the singular", async () => {
  setup([incomingHandoff("a")]);
  await using view = await mountHeader();

  expect(view.labels().some((label) => label.includes("Inbox"))).toBe(false);
  expect(view.labels()).toContain("Duet 1 profile, 1 unread handoff");
});

it("keeps the plain profile label and no dot when nothing is unread", async () => {
  setup([]);
  await using view = await mountHeader();

  expect(view.labels().some((label) => label.includes("Inbox"))).toBe(false);
  expect(view.labels()).toContain("Duet 1 profile");
  expect(view.unreadDots()).toHaveLength(0);
  expect(view.profileTint()).toBeNull();
});

it("leaves the Solos to the composer's agents pill", async () => {
  setup([], { active: 2, needsInput: 1, working: 1 });
  await using view = await mountHeader();

  // The Duet's Solos read from the floating pill, so the rail and header carry only the profile.
  expect(view.labels()).toEqual(["", "Duet 1 profile"]);
});
