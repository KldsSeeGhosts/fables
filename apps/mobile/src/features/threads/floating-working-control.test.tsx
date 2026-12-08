import { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const { tint } = vi.hoisted(() => ({ tint: "rgb(134, 98, 31)" }));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));

vi.mock("react-native-reanimated", () => {
  const animation = {
    duration: () => animation,
    delay: () => animation,
    reduceMotion: () => ({}),
  };
  return {
    default: {
      View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
      createAnimatedComponent: (component: unknown) => component,
    },
    Easing: { cubic: undefined, out: () => undefined },
    FadeIn: animation,
    FadeOut: animation,
    ReduceMotion: { System: 1 },
    useAnimatedStyle: (factory: () => object) => factory(),
    useReducedMotion: () => true,
    useSharedValue: (value: unknown) => ({ value, set: () => undefined }),
    withTiming: (value: unknown) => value,
  };
});

vi.mock("expo-glass-effect", () => ({
  GlassContainer: () => null,
  GlassView: () => null,
}));
vi.mock("uniwind", () => ({
  withUniwind: (component: unknown) => component,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => false,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    style,
    className,
  }: {
    children?: ReactNode;
    style?: { color?: string };
    className?: string;
  }) => (
    <span data-text-color={style?.color} className={className}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name, tintColor }: { name: string | { ios: string }; tintColor?: string }) => (
    <i data-icon={typeof name === "string" ? name : name.ios} data-icon-tint={tintColor} />
  ),
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <span data-control-pill={accessibilityLabel} />
  ),
}));
vi.mock("../../native/native-glass", () => ({
  NATIVE_LIQUID_GLASS_SUPPORTED: false,
}));
vi.mock("../browser/browser-preview-button", () => ({
  BrowserPreviewButton: () => null,
}));
vi.mock("../devices/device-preview-button", () => ({
  DevicePreviewButton: () => null,
}));
vi.mock("./thread-work-log", () => ({
  ShimmeringWorkContent: () => null,
}));

import { FloatingWorkingControl } from "./floating-working-control";
import { resolveThreadAgentsPillSegment } from "./threadAgentsPresentation";

// A Duet's Solos are its app-owned delegations; everything else in its turn is another agent.
const solo = { id: "solo", status: "running", origin: "app_owned", childThreadId: "solo-thread" };

function renderPill(needsInput: number) {
  const agents = resolveThreadAgentsPillSegment({
    turn: { runId: null, turnActive: true, latestTurn: true, subagents: [solo] } as never,
    duet: { active: 2, needsInput },
    needsInputTint: tint,
  });

  return renderToStaticMarkup(
    <FloatingWorkingControl
      colorScheme="light"
      status={null}
      devicePreview={null}
      browserPreview={null}
      canScrollToEnd={false}
      duetLayout
      isAtEndAtom={{} as never}
      onScrollToEnd={() => undefined}
      agents={agents}
      onOpenAgents={() => undefined}
      queuedCount={0}
      onOpenQueue={() => undefined}
    />,
  );
}

const countColor = (html: string) => /data-text-color="([^"]*)"[^>]*>2\/2</.exec(html)?.[1] ?? null;

it("tints the pill's count beside its icon when a Solo needs input", () => {
  const html = renderPill(1);

  expect(html).toContain(`data-icon-tint="${tint}"`);
  expect(countColor(html)).toBe(tint);
});

it("leaves the pill's count and icon at their defaults when no Solo needs input", () => {
  const html = renderPill(0);

  expect(html).toContain(">2/2<");
  expect(html).not.toContain("data-text-color");
  expect(html).not.toContain("data-icon-tint");
});
