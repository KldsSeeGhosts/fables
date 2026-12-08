import { Platform } from "react-native";

import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";

// Fables selects its shell at the app level. Themes select the palette independently.
export const duetShellEnabled: boolean = true;

/** The Duet home list's side gutter beside the sidebar column. */
const DUET_HOME_LIST_GUTTER = 4;

/**
 * The surface class the home list's scroll view paints under UIKit's scroll-edge material.
 * The Duet home's sky paints the whole surface instead, so only the workspace list keeps one.
 */
export function homeListSurfaceClass(input: {
  readonly isDuet: boolean;
  readonly sidebarSurface: boolean;
}): string | undefined {
  return input.isDuet ? undefined : input.sidebarSurface ? "bg-drawer" : "bg-screen";
}

/**
 * The Duet home list's horizontal padding on every platform. The Chorus band bleeds past exactly
 * this much so its wash reaches the surface's edges the way desktop's does.
 */
export function duetHomeListHorizontalPadding(input: {
  /** Whether the list sits in the sidebar pane. */
  readonly sidebar: boolean;
  /** Whether that sidebar is a column beside content rather than an overlay. */
  readonly sidebarSurface: boolean;
  readonly viewportWidth: number;
}): number {
  return (
    (input.sidebarSurface ? DUET_HOME_LIST_GUTTER : 0) +
    // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
    (Platform.OS === "android" && !input.sidebar
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: input.viewportWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0)
  );
}
