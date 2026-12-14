import {
  createContext,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  Image,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Defs, LinearGradient, Pattern, Rect, Stop } from "react-native-svg";

import { MeasuredSvg } from "../../components/ui/MeasuredSvg";
import { flattenThemeColor, themeColorWithAlpha } from "../../lib/mobileTheme";
import { useDuetTokens } from "../captains/useDuetTokens";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  FABLES_DAY_SIDEBAR_VEIL,
  FABLES_SKY_INK,
  FABLES_SKY_THEME_ID,
  FABLES_USER_BUBBLE_RADIUS,
  fablesBubbleRim,
  fablesRowRim,
  fablesSkyGeometry,
  fablesSkyVeil,
  fablesUserBubbleColor,
  fablesUserBubbleGradient,
  type FablesSkyLayer,
  type FablesUserBubbleStyle,
} from "./fablesSkyTheme";

// Resolved on render, so only a mounted Fables sky loads the art.
function skyArt(appearance: "light" | "dark") {
  return appearance === "dark"
    ? require("../../../assets/fables-sky/sky-dark.png")
    : require("../../../assets/fables-sky/sky-light.png");
}

/** The grid's strength, as web's `--fables-sky-gap` shade. */
const GRID_OPACITY = 0.55;

/** How far the hero's veil and the header's band fade out into the bare sky. */
const FADE = 48;

/**
 * Whether the enclosing native column already paints the page's Fables sky, across the rail and
 * system controls beside the page too. The page must skip its own sky and opaque fills.
 */
export const FablesColumnSkyContext = createContext(false);

export function useFablesSky(): boolean {
  return useAppearancePreferences().themeId === FABLES_SKY_THEME_ID;
}

/** The selected Duet row's rim under Fables, or null for every other theme. */
export function useFablesRowRim(): string | null {
  const { themeId, themeAppearance } = useAppearancePreferences();
  return themeId === FABLES_SKY_THEME_ID ? fablesRowRim(themeAppearance) : null;
}

/** The user bubble treatment under Fables, or null for every other theme. */
export function useFablesUserBubble(baseColor: string): FablesUserBubbleStyle | null {
  const { themeId, themeAppearance } = useAppearancePreferences();
  const boosted = useFablesSkyBoosted(themeId === FABLES_SKY_THEME_ID);
  return useMemo(
    () =>
      themeId === FABLES_SKY_THEME_ID
        ? {
            color: boosted ? fablesUserBubbleColor(themeAppearance, true) : baseColor,
            gradient: fablesUserBubbleGradient(themeAppearance, boosted),
            rim: fablesBubbleRim(themeAppearance, boosted),
            radius: FABLES_USER_BUBBLE_RADIUS,
          }
        : null,
    [themeId, themeAppearance, boosted, baseColor],
  );
}

/** The bubble's static diagonal wash. The parent bubble clips it to its own radius. */
export function FablesUserBubbleGradientOverlay(props: {
  readonly gradient: NonNullable<FablesUserBubbleStyle["gradient"]>;
}) {
  const id = `fables-user-bubble-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return (
    <MeasuredSvg
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
    >
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0.18">
          <Stop
            offset="0"
            stopColor={props.gradient.startColor}
            stopOpacity={props.gradient.startOpacity}
          />
          <Stop
            offset="1"
            stopColor={props.gradient.endColor}
            stopOpacity={props.gradient.endOpacity}
          />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </MeasuredSvg>
  );
}

const boostSettings = new Map<string, boolean>();
let boosted = false;
const boostListeners = new Set<() => void>();

function setBoostSetting(name: string, enabled: boolean) {
  boostSettings.set(name, enabled);
  const next = [...boostSettings.values()].some(Boolean);
  if (next === boosted) return;
  boosted = next;
  for (const listener of boostListeners) listener();
}

let boostSubscriptions: ReadonlyArray<{ remove(): void }> = [];

function subscribeBoost(listener: () => void) {
  boostListeners.add(listener);
  if (boostListeners.size === 1) {
    const events =
      Platform.OS === "ios"
        ? (["reduceTransparencyChanged", "darkerSystemColorsChanged"] as const)
        : (["highTextContrastChanged"] as const);
    boostSubscriptions = events.map((name) =>
      AccessibilityInfo.addEventListener(name, (enabled) => setBoostSetting(name, enabled)),
    );
    const queries: ReadonlyArray<readonly [string, Promise<boolean>]> =
      Platform.OS === "ios"
        ? [
            ["reduceTransparencyChanged", AccessibilityInfo.isReduceTransparencyEnabled()],
            ["darkerSystemColorsChanged", AccessibilityInfo.isDarkerSystemColorsEnabled()],
          ]
        : [["highTextContrastChanged", AccessibilityInfo.isHighTextContrastEnabled()]];
    for (const [name, query] of queries) {
      void query.then((enabled) => setBoostSetting(name, enabled)).catch(() => undefined);
    }
  }
  return () => {
    boostListeners.delete(listener);
    if (boostListeners.size > 0) return;
    for (const subscription of boostSubscriptions) subscription.remove();
    boostSubscriptions = [];
  };
}

const subscribeBoostDisabled = () => () => undefined;

/** Reduced transparency and increased contrast deepen every veil, as on web. */
export function useFablesSkyBoosted(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribeBoost : subscribeBoostDisabled,
    () => enabled && boosted,
    () => false,
  );
}

/**
 * Fables' sky pinned to the window's bottom-right, so a sidebar and a chat column beside it read
 * as one sky, under the layer's veil. A grid in the sky's ink turns the halftone's dots into
 * LEDs, as on web. Everything here is static, so a scroll above it never repaints it.
 */
type FablesSkyProps = {
  readonly layer: FablesSkyLayer;
  /** For `hero`: the header's height, which keeps a band of veil behind its controls. */
  readonly topInset?: number;
  readonly remeasureKey?: unknown;
};

export function FablesSky(props: FablesSkyProps) {
  return <FablesSkyCanvas {...props} />;
}

export function FablesSkyCover(props: FablesSkyProps) {
  return <FablesSkyCanvas {...props} hideUntilMeasured />;
}

function FablesSkyCanvas(props: FablesSkyProps & { readonly hideUntilMeasured?: boolean }) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const tokens = useDuetTokens();
  const window = useWindowDimensions();
  const boosted = useFablesSkyBoosted();
  const patternId = `fables-sky-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [origin, setOrigin] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const measure = useCallback(() => {
    ref.current?.measureInWindow((x, y) =>
      setOrigin((old) => (old?.x === x && old.y === y ? old : { x, y })),
    );
  }, []);
  const lastRemeasureKey = useRef(props.remeasureKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the native view's window origin after a keyboard-driven move
  useEffect(() => {
    if (lastRemeasureKey.current === props.remeasureKey) return;
    lastRemeasureKey.current = props.remeasureKey;
    measure();
  }, [measure, props.remeasureKey]);
  const geometry = fablesSkyGeometry(window);
  const ink = FABLES_SKY_INK[themeAppearance];
  const surface =
    props.layer === "sidebar"
      ? flattenThemeColor(tokens.sidebar, tokens.background)
      : themeVariables["--color-screen"];
  const veilOpacity = fablesSkyVeil(props.layer, themeAppearance, boosted);
  const veil = themeColorWithAlpha(surface, veilOpacity);
  const left = origin === null ? 0 : window.width - geometry.width - origin.x;
  const top = origin === null ? 0 : window.height - geometry.height - origin.y;
  const veilContent =
    props.layer === "hero" && themeAppearance === "dark" && !boosted ? (
      <View style={{ height: (props.topInset ?? 0) + FADE }}>
        <View style={{ flex: 1, backgroundColor: veil }} />
        <VeilFade color={surface} opacity={veilOpacity} height={FADE} direction="out" />
      </View>
    ) : props.layer === "sidebar" && themeAppearance === "light" && !boosted ? (
      <DaySidebarVeil color={surface} />
    ) : (
      <View style={[StyleSheet.absoluteFill, { backgroundColor: veil }]} />
    );
  return (
    <View
      // A fold, unfold or rotation remounts the sky so it measures where it now sits.
      key={`${window.width}x${window.height}`}
      ref={ref}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          overflow: "hidden",
          backgroundColor: origin === null && props.hideUntilMeasured ? "transparent" : ink,
        },
      ]}
      onLayout={measure}
    >
      {origin === null ? null : (
        <>
          <Image
            source={skyArt(themeAppearance)}
            fadeDuration={0}
            resizeMode="stretch"
            style={{
              position: "absolute",
              left,
              top,
              width: geometry.width,
              height: geometry.height,
            }}
          />
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <Pattern
                id={patternId}
                patternUnits="userSpaceOnUse"
                x={left}
                y={top}
                width={geometry.dot}
                height={geometry.dot}
              >
                <Rect
                  width={geometry.line}
                  height={geometry.dot}
                  fill={ink}
                  fillOpacity={GRID_OPACITY}
                />
                <Rect
                  x={geometry.line}
                  y={geometry.dot - geometry.line}
                  width={geometry.dot - geometry.line}
                  height={geometry.line}
                  fill={ink}
                  fillOpacity={GRID_OPACITY}
                />
              </Pattern>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#${patternId})`} />
          </Svg>
        </>
      )}
      {origin === null && props.hideUntilMeasured ? null : veilContent}
    </View>
  );
}

/**
 * At standard contrast, this band holds the night greeting and its controls at 4.5:1. By day the
 * hero keeps the thread's full veil, as on web. Render it first inside the hero.
 */
export function FablesHeroVeil() {
  const { themeAppearance, themeId, themeVariables } = useAppearancePreferences();
  const window = useWindowDimensions();
  const boosted = useFablesSkyBoosted();
  if (themeId !== FABLES_SKY_THEME_ID || themeAppearance === "light" || boosted) return null;
  const surface = themeVariables["--color-screen"];
  const opacity = fablesSkyVeil("hero", themeAppearance, false);
  const veil = themeColorWithAlpha(surface, opacity);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{
        position: "absolute",
        top: -FADE,
        bottom: -FADE,
        left: -window.width,
        right: -window.width,
      }}
    >
      <VeilFade color={surface} opacity={opacity} height={FADE} direction="in" />
      <View style={{ flex: 1, backgroundColor: veil }} />
      <VeilFade color={surface} opacity={opacity} height={FADE} direction="out" />
    </View>
  );
}

function VeilFade(props: {
  readonly color: string;
  readonly opacity: number;
  readonly height: number;
  readonly direction: "in" | "out";
}) {
  const id = `fables-veil-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const [from, to] = props.direction === "in" ? [0, props.opacity] : [props.opacity, 0];
  return (
    <Svg width="100%" height={props.height}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={props.color} stopOpacity={from} />
          <Stop offset="1" stopColor={props.color} stopOpacity={to} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** Daylight's sage sidebar veil, thinning down the pane as web's `--fables-day-pane-veil`. */
function DaySidebarVeil(props: { readonly color: string }) {
  const id = `fables-day-sidebar-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return (
    <Svg style={StyleSheet.absoluteFill}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          {FABLES_DAY_SIDEBAR_VEIL.map((stop) => (
            <Stop
              key={stop.offset}
              offset={stop.offset}
              stopColor={props.color}
              stopOpacity={stop.opacity}
            />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}
