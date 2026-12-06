import { useEffect, useRef, useState, type ReactNode } from "react";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import {
  statusMotionEase,
  useRepeatingStatusProgress,
  useStatusMotionEnvironment,
} from "../../lib/status-motion";
import type { DuetCreatureState } from "./DuetCreature";
import { useDuetStateOpacity } from "./nightSkyAnimation";

const HOVER_RISE_MS = 1400;
const HOVER_RAMP_MS = 600;
const SETTLE_MS = 420;
const GLANCE_MS = 520;
const HOVER_LIFT = 0.08;
const HOVER_SCALE = 0.03;
const GLANCE_LIFT = 0.07;
const GLANCE_SCALE = 0.05;

/**
 * Moves a static emblem with transforms only. Working hovers on the shared status clock; each new
 * `glance` plays one short lift. Hidden, offline, archived, backgrounded or Reduce Motion holds it still.
 */
export function DuetEmblemMotion(props: {
  /** The caller's visibility: on screen, focused and in the shown tab. */
  readonly active: boolean;
  readonly state: DuetCreatureState;
  readonly archived?: boolean;
  readonly manageOpacity?: boolean;
  readonly size: number;
  /** Bump to play one lift. */
  readonly glance?: number;
  /** Also lift once each time motion becomes allowed while not working. */
  readonly glanceOnEnter?: boolean;
  readonly children: ReactNode;
}) {
  const { size, glance = 0 } = props;
  const { active, allowed } = useStatusMotionEnvironment();
  const opacity = useDuetStateOpacity({
    state: props.state,
    archived: props.archived ?? false,
    visible: props.manageOpacity === true && props.active && active,
    motionAllowed: allowed,
  });
  const enabled = allowed && props.active && props.archived !== true && props.state !== "offline";
  const working = enabled && props.state === "working";
  // A turn that ends on screen keeps the clock for one settle so the hover lands instead of snapping.
  const [motion, setMotion] = useState({ working, enabled, settling: false });
  if (motion.working !== working || motion.enabled !== enabled) {
    setMotion({ working, enabled, settling: motion.working && !working && enabled });
  }
  const settling = motion.settling && enabled && !working;
  const wave = useRepeatingStatusProgress(working || settling, HOVER_RISE_MS, true);
  const hover = useSharedValue(0);
  const pulse = useSharedValue(1);
  const seen = useRef({ glance, enabled: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the UI-thread hover and ends the settle once it lands
  useEffect(() => {
    cancelAnimation(hover);
    if (working) {
      hover.set(withTiming(1, timing(HOVER_RAMP_MS)));
      return;
    }
    if (!settling) {
      hover.set(0);
      return;
    }
    hover.set(withTiming(0, timing(SETTLE_MS)));
    const timer = setTimeout(
      () => setMotion((current) => ({ ...current, settling: false })),
      SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [hover, settling, working]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays one UI-thread lift per new glance and cancels it when motion stops
  useEffect(() => {
    const before = seen.current;
    seen.current = { glance, enabled };
    if (!enabled) {
      cancelAnimation(pulse);
      pulse.set(1);
      return;
    }
    const entered = props.glanceOnEnter === true && !before.enabled && !working;
    if (!entered && glance === before.glance) return;
    pulse.set(0);
    pulse.set(withTiming(1, timing(GLANCE_MS)));
  }, [enabled, glance, props.glanceOnEnter, pulse, working]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops UI-thread animations that outlive the emblem
  useEffect(
    () => () => {
      cancelAnimation(hover);
      cancelAnimation(pulse);
    },
    [hover, pulse],
  );

  const style = useAnimatedStyle(() => {
    const rise = hover.get() * wave.get();
    const lift = Math.sin(Math.PI * pulse.get());
    return {
      transform: [
        { translateY: -size * (HOVER_LIFT * rise + GLANCE_LIFT * lift) },
        { scale: 1 + HOVER_SCALE * rise + GLANCE_SCALE * lift },
      ],
    };
  });
  return (
    <Animated.View style={[style, props.manageOpacity ? opacity : undefined]}>
      {props.children}
    </Animated.View>
  );
}

function timing(duration: number) {
  return { duration, easing: statusMotionEase, reduceMotion: ReduceMotion.Never };
}
