import { useId } from "react";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useResolveClassNames } from "uniwind";

export function ThreadCanvasFade({ height }: { readonly height: number }) {
  const { backgroundColor } = useResolveClassNames("bg-screen");
  const id = `thread-canvas-${useId().replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return (
    <Svg pointerEvents="none" width="100%" height={height}>
      <Defs>
        <LinearGradient id={id} x1="0%" x2="0%" y1="0%" y2="100%">
          <Stop offset="0%" stopColor={backgroundColor} stopOpacity={0} />
          <Stop offset="100%" stopColor={backgroundColor} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}
