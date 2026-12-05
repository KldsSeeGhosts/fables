import {
  SKY_DISC_SVG,
  soloMoonSvg,
  soloProviderTone,
  type SoloMoonState,
} from "@t3tools/client-runtime/state/night-sky";
import { memo } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

/**
 * A Solo as a moon: the phase is its state, the tone its provider. With a disc it sits on the
 * night-sky disc, which stays dark in light themes. Decorative; rows keep the status in words.
 */
function SoloMoonArt(props: {
  readonly driver: string | null | undefined;
  readonly phase: SoloMoonState["phase"];
  readonly dimmed: boolean;
  readonly size: number;
  readonly disc?: boolean;
}) {
  const moonSize = props.disc ? Math.round(props.size * 0.6) : props.size;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {props.disc ? (
        <View style={{ position: "absolute", inset: 0 }}>
          <SvgXml xml={SKY_DISC_SVG} width={props.size} height={props.size} />
        </View>
      ) : null}
      <View style={props.dimmed ? { opacity: 0.5 } : undefined}>
        <SvgXml
          xml={soloMoonSvg(soloProviderTone(props.driver), props.phase)}
          width={moonSize}
          height={moonSize}
        />
      </View>
    </View>
  );
}

const MemoSoloMoonArt = memo(SoloMoonArt);

export function SoloMoon(props: {
  readonly driver: string | null | undefined;
  readonly state: SoloMoonState;
  readonly size: number;
  readonly disc?: boolean;
}) {
  return (
    <MemoSoloMoonArt
      driver={props.driver}
      phase={props.state.phase}
      dimmed={props.state.dimmed}
      size={props.size}
      disc={props.disc ?? false}
    />
  );
}
