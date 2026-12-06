import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_EMBLEM_SVG, DUET_EMBLEM_SVG } from "@t3tools/client-runtime/state/night-sky";
import type { Captain } from "@t3tools/contracts";
import { memo } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

/** The Duet's state, as desktop's emblem carries it. */
export type DuetCreatureState = "idle" | "working" | "waiting" | "failed" | "offline";

type CreatureCaptain = Pick<Captain, "id" | "avatar"> & Partial<Pick<Captain, "kind">>;

const OFFLINE = { opacity: 0.55 } as const;
const ARCHIVED = { opacity: 0.5 } as const;

function saturate(xml: string, saturation: number) {
  return xml.replace(/#[0-9a-f]{6}/g, (color) => {
    const red = Number.parseInt(color.slice(1, 3), 16);
    const green = Number.parseInt(color.slice(3, 5), 16);
    const blue = Number.parseInt(color.slice(5, 7), 16);
    const grey = 0.213 * red + 0.715 * green + 0.072 * blue;
    const channel = (value: number) =>
      Math.round(grey + (value - grey) * saturation)
        .toString(16)
        .padStart(2, "0");
    return `#${channel(red)}${channel(green)}${channel(blue)}`;
  });
}

function DuetEmblemArt(props: {
  readonly chorus: boolean;
  readonly emblem: ReturnType<typeof captainEmblemOf>;
  readonly size: number;
  readonly archived: boolean;
  readonly offline: boolean;
}) {
  const xml = props.chorus ? CHORUS_EMBLEM_SVG : DUET_EMBLEM_SVG[props.emblem];
  const saturation =
    props.archived || (props.offline && props.chorus) ? 0 : props.offline ? 0.25 : 1;
  return (
    <SvgXml
      xml={saturation === 1 ? xml : saturate(xml, saturation)}
      width={props.size}
      height={props.size}
    />
  );
}

const MemoDuetEmblemArt = memo(DuetEmblemArt);

/** A Duet's static emblem, or Chorus's night sky. Offline dims it; archived fades it. */
export function DuetCreature(props: {
  readonly captain: CreatureCaptain;
  readonly size: number;
  readonly state?: DuetCreatureState;
  readonly archived?: boolean;
  readonly opacityManaged?: boolean;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={
        props.opacityManaged
          ? undefined
          : props.archived
            ? ARCHIVED
            : props.state === "offline"
              ? OFFLINE
              : undefined
      }
    >
      <MemoDuetEmblemArt
        chorus={props.captain.kind === "chorus"}
        emblem={captainEmblemOf(props.captain.avatar)}
        size={props.size}
        archived={props.archived ?? false}
        offline={props.state === "offline"}
      />
    </View>
  );
}

export function DuetProfilePortrait(props: {
  readonly captain: CreatureCaptain;
  readonly state: DuetCreatureState;
  readonly size?: number;
  readonly archived?: boolean;
  readonly opacityManaged?: boolean;
}) {
  return (
    <DuetCreature
      captain={props.captain}
      state={props.state}
      size={props.size ?? 96}
      archived={props.archived ?? false}
      opacityManaged={props.opacityManaged ?? false}
    />
  );
}
