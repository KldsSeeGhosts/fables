import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { createScrollVisibility } from "../../lib/scroll-visibility";
import { CaptainsHomeSection } from "./CaptainsHomeSection";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel: string;
  }) => <button aria-label={accessibilityLabel}>{children}</button>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/WorkingStatusShine", () => ({ WorkingStatusShine: () => null }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../home/home-route-visibility", () => ({ useHomeRouteVisible: () => true }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../threads/thread-list-v2-items", () => ({ ThreadStatusPill: () => null }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => vi.fn() }));
vi.mock("./CaptainOrb", () => ({ CaptainOrb: () => null }));
vi.mock("./CaptainTaskRing", () => ({ CaptainTaskRing: () => null }));
vi.mock("./DuetCreature", () => ({ DuetCreature: () => null }));
vi.mock("./DuetNeedsYouSection", () => ({ useOpenDuetNeedsYouEntry: () => vi.fn() }));
vi.mock("./useDuetNavigation", () => ({ useDuetNavigation: () => true }));
vi.mock("./useDuetShell", () => ({ useDuetShell: () => true }));
vi.mock("./useDuetTokens", () => ({ useDuetTokens: () => ({}) }));
vi.mock("./useCaptainsDirectory", () => ({
  useCaptainsDirectory: () => ({ environments: [{ environmentId, captains }], shells: [] }),
  useFleetChorus: () => null,
  useCaptainAssignments: () => null,
}));

const environmentId = EnvironmentId.make("home");
const captains = Array.from({ length: 8 }, (_, index): Captain => {
  const id = String(index + 1);
  return {
    id: CaptainId.make(id),
    name: `Duet ${id}`,
    role: "",
    instructions: "",
    avatar: { preset: "circle", color: "blue" },
    scopedProjectIds: [],
    reportPolicy: "react",
    coordinatorOnly: false,
    kind: "duet",
    primaryThreadId: ThreadId.make(`captain:${id}:1`),
    earlierThreadIds: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    archivedAt: null,
  };
});

it("renders every active Duet directly on Home in roster order", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <CaptainsHomeSection
          hidden={false}
          viewport={createScrollVisibility()}
          environmentId={null}
          projects={[]}
          selectedThreadKey={null}
        />,
      ),
    );
    const buttons = [...container.querySelectorAll("button")].map((button) => button.ariaLabel);
    expect(buttons.filter((label) => label?.startsWith("Duet ") && label.includes(","))).toEqual(
      captains.map(({ name }) => `${name}, Offline, All projects`),
    );
    expect(buttons.some((label) => label?.startsWith("All Duets"))).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});
