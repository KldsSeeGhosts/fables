import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// The source under test compiles Platform.OS for this platform, so the expectations branch the same way.
const isAndroid = vi.hoisted(() => process.env.T3_MOBILE_TEST_PLATFORM === "android");

const state = vi.hoisted(() => ({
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
    Button: (props: { accessibilityLabel?: string; onPress?: () => void }) => (
      <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress} />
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

function setup(solos?: typeof state.solos) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.solos = solos ?? { active: 0, needsInput: 0, working: 0 };
  state.navigate.mockReset();
}

async function mountHeader(onOpenDuetProfile?: () => void) {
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
        {...(onOpenDuetProfile ? { onOpenDuetProfile } : {})}
        thread={{ environmentId, threadId }}
      />,
    ),
  );
  return {
    openProfile: () =>
      act(() =>
        container.querySelector<HTMLButtonElement>('[aria-label="Duet 1 profile"]')?.click(),
      ),
    text: () => container.textContent ?? "",
    labels: () =>
      Array.from(container.querySelectorAll("button")).flatMap((button) => [
        button.textContent ?? "",
        button.getAttribute("aria-label") ?? "",
      ]),
    [Symbol.asyncDispose]: async () => {
      await act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("leaves the Solos to the composer's agents pill", async () => {
  setup({ active: 2, needsInput: 1, working: 1 });
  await using view = await mountHeader();

  // The Duet's Solos read from the floating pill, so the rail and header carry only the profile.
  expect(view.labels()).toEqual(["", "Duet 1 profile"]);
});

it("uses the workspace inspector for the Duet header profile", async () => {
  setup();
  const open = vi.fn();
  await using view = await mountHeader(open);

  await view.openProfile();
  expect(open).toHaveBeenCalledOnce();
  expect(state.navigate).not.toHaveBeenCalled();
});
