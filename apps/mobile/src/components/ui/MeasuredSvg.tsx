import { useState, type ComponentProps } from "react";
import { View, type ViewProps } from "react-native";
import Svg from "react-native-svg";

import { measuredSvgDimensions, nextSvgCanvasSize, type SvgCanvasSize } from "./measuredSvgSize";

/**
 * react-native-svg resolves percentage geometry against the canvas it first drew and a bounds-only
 * resize does not invalidate that geometry. Numeric width and height props do invalidate it, so feed
 * the host's measured size back after the first layout and every later resize.
 */
export function MeasuredSvg(
  props: Omit<ComponentProps<typeof Svg>, "height" | "style" | "width"> &
    Pick<
      ViewProps,
      "accessibilityElementsHidden" | "importantForAccessibility" | "pointerEvents" | "style"
    > & { readonly className?: string },
) {
  const {
    accessibilityElementsHidden,
    className,
    importantForAccessibility,
    pointerEvents,
    style,
    children,
    ...svgProps
  } = props;
  const [size, setSize] = useState<SvgCanvasSize | null>(null);
  const dimensions = measuredSvgDimensions(size);
  return (
    <View
      accessibilityElementsHidden={accessibilityElementsHidden}
      className={className}
      importantForAccessibility={importantForAccessibility}
      pointerEvents={pointerEvents}
      style={style}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) => nextSvgCanvasSize(previous, { width, height }));
      }}
    >
      <Svg {...svgProps} width={dimensions.width} height={dimensions.height}>
        {children}
      </Svg>
    </View>
  );
}
