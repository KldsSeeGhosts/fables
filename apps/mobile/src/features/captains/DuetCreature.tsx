import { captainEmblemOf } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_EMBLEM_SVG, DUET_EMBLEM_SVG } from "@t3tools/client-runtime/state/night-sky";
import type { Captain } from "@t3tools/contracts";
import { memo } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

/** The Duet's state, as desktop's emblem carries it. Only `offline` changes the drawing. */
export type DuetCreatureState = "idle" | "working" | "waiting" | "failed" | "offline";

type CreatureCaptain = Pick<Captain, "id" | "avatar"> & Partial<Pick<Captain, "kind">>;

const OFFLINE = { opacity: 0.55 } as const;
const ARCHIVED = { opacity: 0.5 } as const;

function DuetEmblemArt(props: {
  readonly chorus: boolean;
  readonly emblem: ReturnType<typeof captainEmblemOf>;
  readonly size: number;
}) {
  return (
    <SvgXml
      xml={props.chorus ? CHORUS_EMBLEM_SVG : DUET_EMBLEM_SVG[props.emblem]}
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
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={props.archived ? ARCHIVED : props.state === "offline" ? OFFLINE : undefined}
    >
      <MemoDuetEmblemArt
        chorus={props.captain.kind === "chorus"}
        emblem={captainEmblemOf(props.captain.avatar)}
        size={props.size}
      />
    </View>
  );
}

export function DuetProfilePortrait(props: {
  readonly captain: CreatureCaptain;
  readonly state: DuetCreatureState;
  readonly size?: number;
}) {
  return <DuetCreature captain={props.captain} state={props.state} size={props.size ?? 96} />;
}
