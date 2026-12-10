import { use } from "react";
import { View } from "react-native";

import { ThreadCanvasFade } from "../threads/ThreadCanvasFade";
import { DuetColumnSkyContext } from "./DuetSidebarSky";

/**
 * Whether a workspace tab page sits on its column's sky. Such a page leaves its own fill clear
 * and draws `DuetColumnSkyFade` instead, so the sky under the bar runs into the page.
 */
export function useOnColumnSky() {
  return use(DuetColumnSkyContext);
}

/** The page fill for a tab page on the column sky: clear at the top, the screen color below. */
export function DuetColumnSkyFade() {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      className="absolute inset-0"
    >
      <ThreadCanvasFade height={120} />
      <View className="flex-1 bg-screen" />
    </View>
  );
}
