import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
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
vi.mock("../../state/threads", () => ({ environmentThreadDetails: {} }));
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
  useCaptainDelegations: () => [],
  useCaptainFamilies: () => undefined,
  useOpenThreadFromSheet: () => () => undefined,
}));
vi.mock("./useAssignmentThreadTargets", () => ({ useAssignmentThreadTargets: () => () => null }));
vi.mock("./useCaptainScratchLineage", () => ({ useCaptainScratchLineage: () => [] }));
vi.mock("./useCaptainsDirectory", () => ({
  useCaptainAssignments: () => [],
  useCaptainsDirectory: () => ({ shells: [] }),
  useCaptainEnvironments: () => [],
}));
vi.mock("./useDuetSolos", () => ({
  useCaptainArchivedShells: () => [],
  useDuetSolos: () => ({ rows: [], visible: [], total: 0 }),
}));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}), useDuetDetailsSky: () => ({}) }));
vi.mock("./DuetDetailsSolos", () => ({ DuetDetailsSolos: () => <div>solos marker</div> }));

import { chorusSkyColors } from "./chorusSky";
import { DuetBriefBody } from "./DuetBriefBody";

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
    />,
  );
}

function renderBody(
  agentWork: typeof agentWorkThread | null,
  bodyCaptain: Captain = captain,
): string {
  return (
    new DOMParser().parseFromString(renderMarkup(agentWork, bodyCaptain), "text/html").body
      .textContent ?? ""
  );
}

it("reads in desktop's order: meters, the Duet's own work, Solos, Scheduled, Library, Workspace", () => {
  const text = renderBody(agentWorkThread);
  const order = [
    "context row marker",
    "agent work marker",
    "solos marker",
    "Scheduled",
    "Library",
    "Instructions",
    "Memories",
    "Digest",
    "Machine",
    "machine load marker",
    "Notifications",
  ];
  const indexes = order.map((marker) => text.indexOf(marker));
  expect(indexes.every((index) => index >= 0)).toBe(true);
  expect([...indexes].sort((left, right) => left - right)).toEqual(indexes);
  expect(text).not.toContain("Crew");
});

it("keeps Solos right after the meters when the Duet has no work thread of its own", () => {
  const text = renderBody(null);
  expect(text).not.toContain("agent work marker");
  expect(text.indexOf("context row marker")).toBeLessThan(text.indexOf("solos marker"));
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
