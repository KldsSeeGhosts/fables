import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import type { ReactElement } from "react";

export function WorkspaceInspectorSwipe({
  direction,
  onSwipe,
  rightInset = 0,
  children,
}: {
  readonly direction: "open" | "close";
  readonly onSwipe: (() => void) | undefined;
  readonly rightInset?: number;
  readonly children: ReactElement;
}) {
  const opening = direction === "open";
  const gesture = usePanGesture({
    enabled: onSwipe !== undefined,
    // Include the content edge on devices with a native right-side rail.
    hitSlop: opening ? { right: 0, width: 40 + rightInset } : undefined,
    activeOffsetX: opening ? -16 : 16,
    failOffsetX: opening ? 16 : -16,
    failOffsetY: [-12, 12],
    runOnJS: true,
    onDeactivate: ({ translationX, canceled }) => {
      if (!canceled && (opening ? translationX <= -48 : translationX >= 48)) onSwipe?.();
    },
  });
  return <GestureDetector gesture={gesture}>{children}</GestureDetector>;
}
