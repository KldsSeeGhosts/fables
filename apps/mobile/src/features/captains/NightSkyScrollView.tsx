import { useIsFocused } from "@react-navigation/native";
import {
  createContext,
  use,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react";
import { View } from "react-native";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { createScrollVisibility, type ScrollVisibility } from "../../lib/scroll-visibility";

const SkyViewport = createContext<{
  readonly viewport: ScrollVisibility;
  readonly content: RefObject<ComponentRef<typeof View> | null>;
  readonly focused: boolean;
} | null>(null);

export function NightSkyScrollView(props: ComponentProps<typeof ScreenScrollView>) {
  const focused = useIsFocused();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const content = useRef<ComponentRef<typeof View>>(null);
  const [viewport] = useState(createScrollVisibility);
  return (
    <ScreenScrollView
      {...props}
      scrollEventThrottle={32}
      onScroll={(event) => {
        viewport.update(
          event.nativeEvent.contentOffset.y,
          event.nativeEvent.layoutMeasurement.height,
        );
        props.onScroll?.(event);
      }}
      onLayout={(event) => {
        viewport.layout(event.nativeEvent.layout.height, 0);
        props.onLayout?.(event);
      }}
    >
      <SkyViewport value={{ viewport, content, focused: focused && tabActive }}>
        <View ref={content} collapsable={false}>
          {props.children}
        </View>
      </SkyViewport>
    </ScreenScrollView>
  );
}

const subscribeNever = () => () => undefined;

export function NightSkyViewportItem({
  children,
  estimatedHeight,
}: {
  children: (active: boolean) => ReactNode;
  estimatedHeight?: number;
}) {
  const viewport = use(SkyViewport);
  const item = useRef<ComponentRef<typeof View>>(null);
  const [bounds, setBounds] = useState<readonly [number, number] | null>(null);
  const visibility = useSyncExternalStore(
    viewport?.focused ? viewport.viewport.subscribe : subscribeNever,
    () => {
      if (!viewport?.focused || bounds === null) return "hidden";
      if (viewport.viewport.isVisible(bounds[0], bounds[1])) return "visible";
      return estimatedHeight !== undefined && viewport.viewport.isVisible(bounds[0], bounds[1], 192)
        ? "nearby"
        : "hidden";
    },
  );
  const placeholder = viewport !== null && estimatedHeight !== undefined && visibility === "hidden";
  return (
    <View
      ref={item}
      collapsable={false}
      style={
        placeholder
          ? { height: bounds === null ? estimatedHeight : bounds[1] - bounds[0] }
          : undefined
      }
      onLayout={() => {
        const content = viewport?.content.current;
        if (!content) return;
        item.current?.measureLayout(content, (_x, y, _width, height) => {
          const bottom = y + height;
          setBounds((current) =>
            current?.[0] === y && current[1] === bottom ? current : [y, bottom],
          );
        });
      }}
    >
      {placeholder ? null : children(visibility === "visible")}
    </View>
  );
}
