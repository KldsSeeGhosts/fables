import type { ComponentPropsWithRef } from "react";
import Animated from "react-native-reanimated";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";

type ScrollViewProps = ComponentPropsWithRef<typeof Animated.ScrollView>;

const THREAD_SCROLL_EDGE_EFFECTS = {
  top: "soft",
  bottom: "hidden",
  left: "hidden",
  right: "hidden",
} as const;

// The composer and overlays beside the feed keep UIKit from finding it on its own, so
// register it with the screen controller. Header minimization observes this scroll view.
export function ThreadFeedScrollView({
  glass,
  ...props
}: ScrollViewProps & { readonly glass?: boolean }) {
  return (
    <NativeScrollViewMarker
      style={{ flex: 1 }}
      scrollEdgeEffects={glass ? THREAD_SCROLL_EDGE_EFFECTS : undefined}
    >
      <Animated.ScrollView {...props} keyboardDismissMode="interactive" />
    </NativeScrollViewMarker>
  );
}

export function ThreadFeedGlassScrollView(props: ScrollViewProps) {
  return <ThreadFeedScrollView {...props} glass />;
}
