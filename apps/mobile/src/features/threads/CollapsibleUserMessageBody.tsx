import { MaskedView } from "@expo/ui/community/masked-view";
import { T } from "gt-react-native";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type ViewInstance,
} from "react-native";
import { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { MeasuredSvg } from "../../components/ui/MeasuredSvg";

const FOLDED_HEIGHT = 176;
const FADE_HEIGHT = 28;
const FADE_BOTTOM_CLEARANCE = 2;
const FADE_START_OFFSET = 1 - FADE_HEIGHT / FOLDED_HEIGHT;
const FADE_END_OFFSET = 1 - FADE_BOTTOM_CLEARANCE / FOLDED_HEIGHT;

// Fold only when opening at least doubles what is on screen, matching web's useTallEnoughToFold.
const isTallEnoughToFold = (height: number) => height >= FOLDED_HEIGHT * 2;

export function CollapsibleUserMessageBody(props: {
  readonly collapsible: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const gradientId = `user-message-fade-${useId().replaceAll(":", "")}`;
  const contentRef = useRef<ViewInstance>(null);
  const [tallEnough, setTallEnough] = useState(false);
  const [contentWidth, setContentWidth] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered size; measuring before paint avoids one unfolded frame
  useLayoutEffect(() => {
    const bounds = contentRef.current?.getBoundingClientRect();
    if (bounds === undefined) return;
    const nextTallEnough = isTallEnoughToFold(bounds.height);
    setTallEnough(nextTallEnough);
    if (nextTallEnough) setContentWidth(bounds.width);
  }, []);
  const canCollapse = props.collapsible && tallEnough;
  const collapsed = canCollapse && !props.expanded;
  const content = (
    <View
      ref={contentRef}
      onLayout={(event: LayoutChangeEvent) => {
        // Folded, Yoga reports the clipped height, which would read as short and unfold it in a loop.
        if (!collapsed) {
          const nextTallEnough = isTallEnoughToFold(event.nativeEvent.layout.height);
          setTallEnough(nextTallEnough);
          if (nextTallEnough) setContentWidth(event.nativeEvent.layout.width);
        }
      }}
    >
      {props.children}
    </View>
  );

  return (
    <View>
      <View style={collapsed ? { maxHeight: FOLDED_HEIGHT, overflow: "hidden" } : undefined}>
        {collapsed ? (
          <MaskedView
            style={{ height: FOLDED_HEIGHT, width: contentWidth, maxWidth: "100%" }}
            maskElement={
              <MeasuredSvg
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                pointerEvents="none"
                style={StyleSheet.absoluteFill}
              >
                <Defs>
                  <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
                    <Stop offset={0} stopColor="white" stopOpacity={1} />
                    <Stop offset={FADE_START_OFFSET} stopColor="white" stopOpacity={1} />
                    <Stop offset={FADE_END_OFFSET} stopColor="white" stopOpacity={0} />
                    <Stop offset={1} stopColor="white" stopOpacity={0} />
                  </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
              </MeasuredSvg>
            }
          >
            {content}
          </MaskedView>
        ) : (
          content
        )}
      </View>
      {canCollapse ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.expanded }}
          onPress={props.onToggle}
          className="mt-1.5 min-h-11 items-end justify-center active:opacity-70"
        >
          <Text className="font-t3-medium text-xs text-user-bubble-foreground-muted">
            {props.expanded ? <T>Show less</T> : <T>Show full message</T>}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
