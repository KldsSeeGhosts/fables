import { HeaderHeightContext } from "@react-navigation/elements";
import { use, useState, type ReactNode } from "react";
import { StyleSheet, View, type ColorValue } from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaFrame,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { DuetColumnSkyContext, DuetSidebarSky } from "../features/captains/DuetSidebarSky";
import { duetShellEnabled } from "../features/captains/duetShell";
import { FablesColumnSkyContext, FablesSky, useFablesSky } from "../features/fables-sky/FablesSky";
import type { FablesSkyLayer } from "../features/fables-sky/fablesSkyTheme";
import { useDuetTokens } from "../features/captains/useDuetTokens";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../features/layout/workspace/WorkspaceTabsContext";
import { NativeColumnLayoutMetricsContext } from "./native-layout-metrics";
import type { NativeLayoutMetrics } from "../lib/reserved-regions";
import { NativeLayoutObserver } from "./NativeLayoutObserver";
import {
  NativeWorkspaceTabActivityContext,
  WorkspaceColumnMetricsContext,
} from "./v5-workspace-context";

export function NativeColumnContent(props: {
  readonly children: ReactNode;
  readonly primary?: boolean;
  readonly insetTop?: boolean;
  readonly insetHorizontally?: boolean;
  readonly backgroundColor?: ColorValue;
  /** Paints the Duet sky across the whole column surface, under the rail and the status band. */
  readonly sky?: boolean;
  /** Under the Fables theme, paints the page's sky layer across the whole column. */
  readonly fablesSky?: FablesSkyLayer;
  /** Whether the column's route is on screen; false parks its winks. */
  readonly skyVisible?: boolean;
  /** Shares this column's metrics across workspace tabs; see `WorkspaceColumnMetricsContext`. */
  readonly column?: string;
}) {
  const tabActivity = use(NativeWorkspaceTabActivityContext);
  // The Duet shell draws columns flush on one surface, split from the sidebar by a hairline.
  const duetShell = duetShellEnabled;
  // The column sky paints every pixel of the surface, so no opaque fill beneath it may cover
  // the wash: the column root and the content wrapper keep theirs only when no sky paints.
  const columnSky = props.sky === true && duetShell;
  // The page's own Fables sky stops at the safe area, leaving the rail on the flat column fill.
  const fablesSky = useFablesSky() && !columnSky ? props.fablesSky : undefined;
  const paintsSky = columnSky || fablesSky !== undefined;
  const tokens = useDuetTokens();
  // Tab pages draw on the Home column's sky too; only the Chats tab lets its stars wink.
  const chatsTab = useWorkspaceTabsSelector((state) => state.selectedTab === "threads") !== false;
  const settingsOpen = useWorkspaceTabControls()?.settingsOpen === true;
  const winks = props.skyVisible === true && chatsTab && !settingsOpen;
  const shared = use(WorkspaceColumnMetricsContext);
  const [measured, setMeasured] = useState<NativeLayoutMetrics | null>(null);
  const onMetrics = (next: NativeLayoutMetrics) => {
    // A hidden tab's insets lack the bars UIKit lays out only for the selected tab.
    if (tabActivity && !tabActivity.isActive()) return;
    setMeasured(next);
    if (props.column !== undefined) shared?.publish(props.column, next);
  };
  const metrics =
    measured ?? (props.column === undefined ? null : (shared?.byColumn.get(props.column) ?? null));
  // Until the body measures itself, its provider would hand down the window's insets. A native
  // scroll view given that top inset and then 0 is left scrolled down by the difference.
  const windowInsets = useSafeAreaInsets();
  const bodyMetrics = {
    frame: useSafeAreaFrame(),
    insets: {
      top: props.insetTop === false ? windowInsets.top : 0,
      bottom: windowInsets.bottom,
      left: props.insetHorizontally === false ? windowInsets.left : 0,
      right: props.insetHorizontally === false ? windowInsets.right : 0,
    },
  };
  // A flush Duet column's bar and rail sit on this fill, so pages there match their own surface.
  const columnFill = props.primary ? "bg-drawer" : duetShell ? "bg-screen" : "bg-header";
  return (
    <View
      className={paintsSky ? "flex-1" : `flex-1 ${columnFill}`}
      style={columnSky ? { backgroundColor: tokens.background } : undefined}
    >
      {columnSky ? <DuetSidebarSky visible={winks} /> : null}
      {fablesSky ? <FablesSky layer={fablesSky} topInset={metrics?.safeArea.top} /> : null}
      <SafeAreaProvider style={{ flex: 1 }}>
        <SafeAreaView
          edges={{
            top: props.insetTop === false ? "off" : "additive",
            left: props.insetHorizontally === false ? "off" : "additive",
            right: props.insetHorizontally === false ? "off" : "additive",
          }}
          style={{ flex: 1 }}
        >
          <View
            className={`flex-1 overflow-hidden ${paintsSky ? "" : props.primary ? "bg-drawer" : "bg-screen"} ${props.insetTop === false || duetShell ? "" : "rounded-t-[28px]"}`}
            style={
              props.backgroundColor === undefined
                ? undefined
                : { backgroundColor: props.backgroundColor }
            }
          >
            {/* Descendants measure the inset body so they don't reserve the native bar twice. */}
            <SafeAreaProvider initialMetrics={bodyMetrics} style={{ flex: 1 }}>
              <NativeLayoutObserver onChange={onMetrics} />
              <NativeColumnLayoutMetricsContext value={metrics}>
                <HeaderHeightContext value={metrics?.safeArea.top ?? undefined}>
                  <DuetColumnSkyContext value={columnSky}>
                    <FablesColumnSkyContext value={fablesSky !== undefined}>
                      {props.children}
                    </FablesColumnSkyContext>
                  </DuetColumnSkyContext>
                </HeaderHeightContext>
              </NativeColumnLayoutMetricsContext>
            </SafeAreaProvider>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
      {duetShell && props.primary ? (
        <View
          pointerEvents="none"
          className="absolute bottom-0 right-0 top-0 bg-drawer-border"
          style={{ width: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </View>
  );
}
