import { useGT } from "gt-react-native";

import type { DuetEmblem, DuetPalette } from "@t3tools/client-runtime/state/captain-palette";

/** Names for the Captain icon picker's creatures and colours. */
export function useCaptainAvatarLabels(): {
  emblems: Record<DuetEmblem, string>;
  palettes: Record<DuetPalette, string>;
} {
  const gt = useGT();
  return {
    emblems: {
      orb: gt({ context: "Duet avatar emblem" })`Wave orb`,
      sunburst: gt({ context: "Duet avatar emblem" })`Ripple`,
      "twin-arcs": gt({ context: "Duet avatar emblem" })`Twin wave`,
      "heart-wave": gt({ context: "Duet avatar emblem" })`Heart wave`,
      terminal: gt({ context: "Duet avatar emblem" })`Zigzag`,
      prism: gt({ context: "Duet avatar emblem" })`Prism`,
      orbit: gt({ context: "Duet avatar emblem" })`Orbit`,
      horizon: gt({ context: "Duet avatar emblem" })`Horizon`,
    },
    palettes: {
      terracotta: gt({ context: "color" })`Terracotta`,
      rose: gt({ context: "color" })`Rose`,
      cobalt: gt({ context: "color" })`Cobalt`,
      sage: gt({ context: "color" })`Sage`,
      ochre: gt({ context: "color" })`Ochre`,
      plum: gt({ context: "color" })`Plum`,
      coral: gt({ context: "color" })`Coral`,
      slate: gt({ context: "color" })`Slate`,
      teal: gt({ context: "color" })`Teal`,
      moss: gt({ context: "color" })`Moss`,
      indigo: gt({ context: "color" })`Indigo`,
      berry: gt({ context: "color" })`Berry`,
    },
  };
}
