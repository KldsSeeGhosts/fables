import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_ACCENT, DUET_EMBLEM_ACCENT } from "@t3tools/client-runtime/state/night-sky";
import type { Captain } from "@t3tools/contracts";
import { StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { SpinningStatusRing } from "./CaptainTaskRing";
import { DuetCreature } from "./DuetCreature";

export function CaptainOrb(props: {
  readonly captain: Pick<Captain, "id" | "avatar"> & Partial<Pick<Captain, "kind">>;
  readonly size?: number;
  readonly working?: boolean;
  readonly attention?: number;
  /** Spins the working ring while the row is on screen. */
  readonly visible?: boolean;
}) {
  const size = props.size ?? 36;
  const attention = props.attention ?? 0;
  const accent =
    props.captain.kind === "chorus"
      ? CHORUS_ACCENT
      : DUET_EMBLEM_ACCENT[captainEmblemOf(props.captain.avatar)];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
    >
      <DuetCreature captain={props.captain} size={size * (props.working ? 0.72 : 0.86)} />
      {props.working ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <SpinningStatusRing visible={props.visible === true && attention === 0}>
            <Svg width={size} height={size} viewBox="0 0 40 40">
              <Circle
                cx="20"
                cy="20"
                r="18.5"
                fill="none"
                stroke={accent}
                strokeWidth="1.6"
                strokeDasharray="4 3"
                strokeLinecap="round"
              />
            </Svg>
          </SpinningStatusRing>
        </View>
      ) : null}
      {attention > 0 ? (
        <View className="absolute -right-1 -top-1 min-w-4 items-center justify-center rounded-full bg-warning px-1">
          <Text className="font-t3-bold text-3xs text-warning-foreground">{attention}</Text>
        </View>
      ) : null}
    </View>
  );
}
