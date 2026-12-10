import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useDuetDetailsSky } from "./useDuetTokens";

const BAND_HEIGHT = 300;

/**
 * The band of the sidebar's deep dusk behind a details head, fading to the page as desktop's
 * details pane does. It sits behind the sheet's chrome and draws once.
 */
export function DuetDetailsBand() {
  const sky = useDuetDetailsSky();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      className="absolute inset-x-0 top-0"
      style={{ height: BAND_HEIGHT }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="duetDetailsBand" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={sky.band} />
            <Stop offset="0.5" stopColor={sky.bandMid} />
            <Stop offset="1" stopColor={sky.page} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#duetDetailsBand)" />
      </Svg>
    </View>
  );
}
