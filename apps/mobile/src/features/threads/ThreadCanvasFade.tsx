import { MaskedView } from "@expo/ui/community/masked-view";
import { useEffect, useId, useState } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardEvents } from "react-native-keyboard-controller";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useResolveClassNames } from "uniwind";

import { MeasuredSvg } from "../../components/ui/MeasuredSvg";
import { FablesSkyCover } from "../fables-sky/FablesSky";
import { resolveThreadCanvasBackdrop, type ThreadCanvasSkyMask } from "./threadCanvasBackdrop";

export function ThreadCanvasFade({ height }: { readonly height: number }) {
  const { backgroundColor } = useResolveClassNames("bg-screen");
  const id = `thread-canvas-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return (
    <Svg pointerEvents="none" width="100%" height={height}>
      <Defs>
        <LinearGradient id={id} x1="0%" x2="0%" y1="0%" y2="100%">
          <Stop offset="0%" stopColor={backgroundColor} stopOpacity={0} />
          <Stop offset="100%" stopColor={backgroundColor} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

function useKeyboardSettledVersion() {
  const [version, setVersion] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native keyboard settle events while the cover is mounted
  useEffect(() => {
    const settle = () => setVersion((current) => current + 1);
    const subscriptions = [
      KeyboardEvents.addListener("keyboardDidShow", settle),
      KeyboardEvents.addListener("keyboardDidHide", settle),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return version;
}

function ThreadCanvasSkyCover({ mask }: { readonly mask: ThreadCanvasSkyMask }) {
  const id = `thread-canvas-sky-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const keyboardSettledVersion = useKeyboardSettledVersion();
  return (
    <MaskedView
      style={StyleSheet.absoluteFill}
      maskElement={
        <MeasuredSvg
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
        >
          <Defs>
            <LinearGradient
              id={id}
              x1="0"
              x2="0"
              y1="0"
              y2={mask.fadeHeight}
              gradientUnits={mask.gradientUnits}
            >
              <Stop offset="0" stopColor="white" stopOpacity={mask.fadeStartOpacity} />
              <Stop offset="1" stopColor="white" stopOpacity={mask.fadeEndOpacity} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={mask.fadeHeight} fill={`url(#${id})`} />
          <Rect y={mask.opaqueY} width="100%" height="100%" fill="white" />
        </MeasuredSvg>
      }
    >
      <FablesSkyCover layer="thread" remeasureKey={keyboardSettledVersion} />
    </MaskedView>
  );
}

export function ThreadCanvasBackdrop(props: {
  readonly fablesSky: boolean;
  readonly height: number;
}) {
  const backdrop = resolveThreadCanvasBackdrop({
    fablesSky: props.fablesSky,
    fadeHeight: props.height,
  });
  return backdrop.kind === "fables-sky" ? (
    <ThreadCanvasSkyCover mask={backdrop.mask} />
  ) : (
    <>
      <ThreadCanvasFade height={props.height} />
      <View className="flex-1 bg-screen" />
    </>
  );
}
