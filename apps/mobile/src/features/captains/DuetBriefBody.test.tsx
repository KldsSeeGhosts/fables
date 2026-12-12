import { selectDuetSolos } from "@t3tools/client-runtime/state/captain-tasks";
import {
  CaptainId,
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type Captain,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { act, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

vi.mock("@react-navigation/native", () => ({
  StackActions: { push: () => ({ type: "PUSH" }) },
  useNavigation: () => ({
    navigate: () => undefined,
    dispatch: () => undefined,
    isFocused: () => true,
    goBack: () => undefined,
  }),
  useIsFocused: () => true,
}));
const state = vi.hoisted(() => ({
  appearance: "light" as "light" | "dark",
  peerMessaging: false,
  subagents: [] as OrchestrationV2Subagent[],
  nowMs: Date.parse("2026-11-25T12:00:00.000Z"),
  openThread: vi.fn(),
}));

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: state.appearance }),
}));
vi.mock("react-native", () => ({
  View: ({ children, style }: { children?: ReactNode; style?: unknown }) => (
    <div style={style as React.CSSProperties}>{children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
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
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({
  alert: () => undefined,
  confirm: () => undefined,
}));
vi.mock("../../components/ui/ListToggleRow", () => ({ ListToggleRow: () => null }));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: { options: ReadonlyArray<{ label: string }>; selected: string }) => (
    <div role="tablist" data-selected={props.selected}>
      {props.options.map((option) => option.label).join(",")}
    </div>
  ),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () =>
    state.peerMessaging
      ? { environment: { capabilities: { captainPeerMessaging: true } } }
      : undefined,
  useProject: () => undefined,
  useProjects: () => [],
  useQuietThreadShell: () => null,
}));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../lib/clock", () => ({
  useNowMinuteMs: () => state.nowMs,
  useNowAfter: () => state.nowMs,
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { getNodes: () => new Map() } }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { stopWorkflow: { permissionAtom: () => null } },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {},
  environmentThreads: { stateAtom: () => null },
  threadEnvironment: { interruptTurn: {} },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => [() => undefined, {}],
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: () => undefined }));
vi.mock("../threads/SubagentRow", () => ({ DuetSoloStatus: () => null }));
vi.mock("../threads/useOpenDuetSolo", () => ({ useOpenDuetSolo: () => () => false }));
vi.mock("../threads/useOpenLinkedThread", () => ({
  useOpenLinkedThreadRead: () => () => undefined,
}));
vi.mock("./CaptainScratchLineageSection", () => ({ CaptainScratchLineageSection: () => null }));
vi.mock("./DuetBriefAutomations", () => ({ DuetBriefAutomations: () => null }));
vi.mock("./DuetConversationFileCard", () => ({ DuetConversationFileCard: () => null }));
vi.mock("./DuetContextRow", () => ({ DuetContextRow: () => <div>context row marker</div> }));
vi.mock("./DuetCreature", () => ({ DuetCreature: () => null }));
vi.mock("./DuetEmblemMotion", () => ({ DuetEmblemMotion: () => null }));
vi.mock("./DuetMachineLoad", () => ({ DuetMachineLoad: () => <div>machine load marker</div> }));
vi.mock("./DuetProfileAgentWork", () => ({
  DuetProfileAgentWork: () => <div>agent work marker</div>,
}));
vi.mock("./DuetProfileChrome", () => ({
  useDuetProfileStatus: () => ({
    state: "idle",
    badge: null,
    dot: "black",
    color: "black",
    label: "Idle",
  }),
}));
vi.mock("./LayeredDuetEmblem", () => ({ LayeredDuetEmblem: () => null }));
vi.mock("./NightSkyScrollView", () => ({
  NightSkyViewportItem: ({ children }: { children: (active: boolean) => ReactNode }) => (
    <div>{children(true)}</div>
  ),
}));
vi.mock("./SoloMoon", () => ({ SoloMoon: () => null }));
vi.mock("./SoloRowMeta", () => ({
  soloRowModelName: () => "",
  SoloRowTime: () => null,
  SoloSpeedBolt: () => null,
}));
vi.mock("./captainAvatarLabels", () => ({ useCaptainAvatarLabels: () => ({ emblems: {} }) }));
vi.mock("./captainSheetSupport", () => ({
  useCaptainDelegations: () => state.subagents,
  useCaptainFamilies: () => undefined,
  useOpenThreadFromSheet: () => state.openThread,
}));
vi.mock("./useAssignmentThreadTargets", () => ({
  useAssignmentThreadTargets: () => (target: unknown) => target,
}));
vi.mock("./useCaptainScratchLineage", () => ({ useCaptainScratchLineage: () => [] }));
vi.mock("./useCaptainsDirectory", () => ({
  useCaptainAssignments: () => null,
  useCaptainsDirectory: () => ({ shells: [] }),
  useCaptainEnvironments: () => [],
}));
vi.mock("./useDuetSolos", () => ({
  useCaptainArchivedShells: () => [],
  useDuetSolos: (environmentId: EnvironmentId, captain: Captain) =>
    selectDuetSolos({
      captain,
      shells: [],
      assignments: null,
      lineage: { environmentId, threadId: captain.primaryThreadId, subagents: state.subagents },
    }),
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}), useDuetDetailsSky: () => ({}) }));

import { chorusSkyColors } from "./chorusSky";
import { DuetBriefBody, DuetProfileLineage } from "./DuetBriefBody";
import { DuetDetailsSolos } from "./DuetDetailsSolos";

const environmentId = EnvironmentId.make("duet-env");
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
  primaryThreadId: ThreadId.make("captain:duet:1"),
  earlierThreadIds: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  archivedAt: null,
};
const agentWorkThread = {
  environmentId,
  threadId: ThreadId.make("captain:duet:work"),
};

function renderMarkup(
  agentWork: typeof agentWorkThread | null,
  bodyCaptain: Captain = captain,
  providerAgents: ReactNode = <div>provider roster marker</div>,
): string {
  return renderToStaticMarkup(
    <DuetBriefBody
      environmentId={environmentId}
      captain={bodyCaptain}
      machine="Studio"
      hostAvailable
      agentWorkThread={agentWork}
      editable={false}
      menu={null}
      hasCrew={false}
      onOpenLibrary={() => undefined}
      onEdit={() => undefined}
      onOpenLineage={() => undefined}
      closeSheet={() => undefined}
      providerAgents={providerAgents}
    />,
  );
}

function renderBody(
  agentWork: typeof agentWorkThread | null,
  bodyCaptain: Captain = captain,
  providerAgents: ReactNode = <div>provider roster marker</div>,
): string {
  return (
    new DOMParser().parseFromString(
      renderMarkup(agentWork, bodyCaptain, providerAgents),
      "text/html",
    ).body.textContent ?? ""
  );
}

function expectInOrder(text: string, order: ReadonlyArray<string>) {
  const indexes = order.map((marker) => text.indexOf(marker));
  expect(indexes.every((index) => index >= 0)).toBe(true);
  expect([...indexes].sort((left, right) => left - right)).toEqual(indexes);
}

it("leads with identity, context, profile controls, Agent tasks, Solos, and remaining sections", () => {
  const text = renderBody(agentWorkThread);
  expectInOrder(text, [
    "Duet 1",
    "Idle",
    "context row marker",
    "Unavailable",
    "agent work marker",
    "No Solos running",
    "History",
    "provider roster marker",
    "Scheduled",
    "Library",
    "Instructions",
    "Memories",
    "Digest",
    "Machine",
    "machine load marker",
    "Notifications",
  ]);
  const markup = renderMarkup(agentWorkThread);
  expect(markup.match(/>Solos</g)).toHaveLength(1);
  expect(markup.match(/>History</g)).toHaveLength(1);
  expect(text.match(/context row marker/g)).toHaveLength(1);
  expect(text.match(/agent work marker/g)).toHaveLength(1);
  expect(text.match(/No Solos running/g)).toHaveLength(1);
  expect(text).not.toContain("Crew");
});

it("keeps Solos right after the profile controls when the Duet has no work thread of its own", () => {
  const text = renderBody(null);
  expect(text).not.toContain("agent work marker");
  expectInOrder(text, ["Duet 1", "context row marker", "Unavailable", "No Solos running"]);
});

it.each([
  // The working pill, inspector edge swipe, and wide header all open the Agents-bearing details.
  { entry: "Agents", providerAgents: <div>provider roster marker</div> },
  // The toolbar, compact header, and direct profile open the same details without that roster.
  { entry: "profile", providerAgents: null },
])("keeps the same identity-first order for $entry entries", ({ providerAgents }) => {
  const text = renderBody(agentWorkThread, captain, providerAgents);
  expectInOrder(text, [
    "Duet 1",
    "Idle",
    "context row marker",
    "Unavailable",
    "agent work marker",
    "No Solos running",
    "History",
    ...(providerAgents === null ? [] : ["provider roster marker"]),
    "Scheduled",
  ]);
  expect(text.match(/No Solos running/g)).toHaveLength(1);
});

it("moves a finished Solo directly to History and opens its result the same day", async () => {
  const now = DateTime.makeUnsafe(state.nowMs);
  const solo = (
    title: string,
    status: OrchestrationV2Subagent["status"],
  ): OrchestrationV2Subagent => ({
    id: NodeId.make(title),
    threadId: captain.primaryThreadId,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: ThreadId.make(title),
    nativeTaskRef: null,
    prompt: title,
    title,
    model: null,
    status,
    result: status === "completed" ? "Tests passed" : null,
    startedAt: DateTime.makeUnsafe(state.nowMs - 240_000),
    completedAt: status === "completed" ? now : null,
    updatedAt: now,
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const openHistory = () =>
    root.render(
      <DuetProfileLineage
        environmentId={environmentId}
        captain={captain}
        hostAvailable
        machine="Studio"
        closeSheet={() => {}}
      />,
    );
  const renderSolos = () =>
    act(() =>
      root.render(
        <DuetDetailsSolos
          environmentId={environmentId}
          captain={captain}
          hostAvailable
          onOpenHistory={openHistory}
        />,
      ),
    );
  try {
    state.subagents = [solo("Build", "running"), solo("Lint", "completed")];
    await renderSolos();
    expect(container.textContent).toContain("1 running");
    expect(container.textContent).toContain("Build");
    expect(container.textContent).toContain("Working 4m");
    expect(container.textContent).not.toMatch(/Today|Lint/);
    expect(container.querySelector('[aria-label="History, 2"]')).not.toBeNull();

    state.subagents = [solo("Build", "completed"), solo("Lint", "completed")];
    await renderSolos();
    expect(container.textContent).toContain("No Solos running");
    expect(container.textContent).not.toMatch(/Today|Build|Lint|1 running/);
    await act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="History, 2"]')!.click(),
    );
    expect(container.textContent).toContain("Finished Solos");
    expect(container.textContent).toContain("Lint");
    await act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Build, Tests passed"]')!.click(),
    );
    expect(state.openThread).toHaveBeenCalledWith(environmentId, ThreadId.make("Build"));
  } finally {
    state.subagents = [];
    await act(() => root.unmount());
  }
});

it("has no Handoffs row in the Now tab, even with peer messaging enabled", () => {
  state.peerMessaging = true;
  expect(renderBody(agentWorkThread)).not.toContain("Handoffs");
});

it("rings the Chorus emblem in its own sky and leaves the Duet's emblem plain", () => {
  const chorus: Captain = {
    ...captain,
    id: CaptainId.make("chorus"),
    name: "Chorus",
    kind: "chorus",
  };
  const ring = chorusSkyColors("light").ring;
  expect(renderMarkup(agentWorkThread, chorus)).toContain(ring);
  expect(renderMarkup(agentWorkThread)).not.toContain(ring);
});
