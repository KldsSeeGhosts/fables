import { useGT } from "gt-react-native";

import type { DuetEmblem } from "@t3tools/client-runtime/state/captain-palette";

/** Names for the Duet emblem picker. */
export function useCaptainAvatarLabels(): { emblems: Record<DuetEmblem, string> } {
  const gt = useGT();
  return {
    emblems: {
      orb: gt({ context: "Duet avatar emblem" })`Lantern`,
      sunburst: gt({ context: "Duet avatar emblem" })`Comet`,
      "twin-arcs": gt({ context: "Duet avatar emblem" })`Twin peaks`,
      "heart-wave": gt({ context: "Duet avatar emblem" })`Bloom`,
      terminal: gt({ context: "Duet avatar emblem" })`Lit window`,
      prism: gt({ context: "Duet avatar emblem" })`Lighthouse`,
      orbit: gt({ context: "Duet avatar emblem" })`Orbit`,
      horizon: gt({ context: "Duet avatar emblem" })`Horizon`,
      "paper-boat": gt({ context: "Duet avatar emblem" })`Paper boat`,
      "open-book": gt({ context: "Duet avatar emblem" })`Open book`,
      moth: gt({ context: "Duet avatar emblem" })`Moth`,
    },
  };
}
