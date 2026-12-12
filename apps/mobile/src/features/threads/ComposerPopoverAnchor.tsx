import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { COMPOSER_POPOVER_GAP, useComposerPopoverHost } from "./ComposerPopoverHost";

type Frame = { readonly x: number; readonly y: number; readonly width: number };

export function ComposerPopoverAnchor(props: {
  readonly children: ReactNode;
  /** For content that is not interactive: touches around and on it reach what is underneath. */
  readonly passthrough?: boolean;
}) {
  const host = useComposerPopoverHost();
  const anchorRef = useRef<ViewInstance>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const setHostContent = host?.setContent;
  const popoverHeight = host?.popoverHeight;
  const topInset = host?.topInset;
  const bottom = (frame?.y ?? 0) - COMPOSER_POPOVER_GAP;
  const viewport = useAnimatedStyle(() => {
    const top = Math.max(0, topInset?.value ?? 0);
    return { top, height: Math.max(0, bottom - top) };
  });

  const measure = () => {
    const hostView = host?.hostRef.current;
    if (!hostView) return;
    anchorRef.current?.measureLayout(hostView, (x, y, width) => {
      setFrame((current) =>
        current?.x === x && current.y === y && current.width === width ? current : { x, y, width },
      );
    });
  };

  // Ancestor layout can move the anchor without resizing it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remeasures the native anchor after commits
  useEffect(() => {
    measure();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the picker in the keyboard host above the transcript
  useEffect(() => {
    setHostContent?.(
      frame === null ? null : (
        <Animated.View
          pointerEvents={props.passthrough ? "none" : "box-none"}
          className="absolute justify-end overflow-hidden"
          style={[{ left: frame.x, width: frame.width }, viewport]}
        >
          {props.children}
        </Animated.View>
      ),
    );
  }, [frame, props.children, props.passthrough, setHostContent, viewport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the host content and its measured height when the picker closes
  useEffect(
    () => () => {
      setHostContent?.(null);
      popoverHeight?.set(0);
    },
    [setHostContent, popoverHeight],
  );

  if (host === null) {
    return (
      <View
        pointerEvents={props.passthrough ? "none" : undefined}
        className="absolute inset-x-0 bottom-full z-10 mb-2"
      >
        {props.children}
      </View>
    );
  }

  return (
    <View
      ref={anchorRef}
      collapsable={false}
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={measure}
    />
  );
}
