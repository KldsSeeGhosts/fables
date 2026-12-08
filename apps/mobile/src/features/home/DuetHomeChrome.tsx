import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { Menu } from "../../components/ui/Menu";
import { usePaneRole } from "../../components/ui/Pane";
import { useHardwareBack } from "../../lib/backHandler";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useCaptainCreateDestinations } from "../captains/CaptainCreateSheet";
import { DuetColumnSkyContext, DuetSidebarSky } from "../captains/DuetSidebarSky";
import { useDuetTokens } from "../captains/useDuetTokens";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useEnabledNavigationTabs,
} from "../layout/workspace/navigation-tabs";
import { useSystemWorkspaceTabBar } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { WorkspaceConnectionTitle } from "./WorkspaceConnectionTitle";

const PULL_REQUEST_ICON = require("../../../assets/icons/pull-request.png");
const ISSUE_ICON = require("../../../assets/icons/issue.png");
const ROUND_TARGET = { width: 44, height: 44 } as const;

export function DuetHomeChrome(props: {
  readonly children: ReactNode;
  readonly visible: boolean;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const tokens = useDuetTokens();
  const workspace = useWorkspaceTabControls();
  const selectTab = useSelectWorkspaceTab();
  const tabs = useEnabledNavigationTabs();
  const { startNewTask, togglePrimarySidebar } = useAdaptiveWorkspaceLayout();
  const sidebar = usePaneRole() === "sidebar";
  const columnSky = use(DuetColumnSkyContext);
  const canCreateDuet = useCaptainCreateDestinations().length > 0;
  const insets = useSafeAreaInsets();
  const column = useNativeColumnLayoutMetrics();
  const safeArea = column?.safeArea ?? insets;
  // The folded Duo's vertical bar hosts compose, search and the tabs natively.
  const nativeRail = useDeviceType() === "duo-folded" && !sidebar;
  const [localSearchOpen, setLocalSearchOpen] = useState(false);
  const searchMode = useWorkspaceTabsSelector((state) => state.tabs.threads.searchMode);
  const searchOpen = searchMode === undefined ? localSearchOpen : searchMode !== "resting";
  const searching = searchOpen || props.query !== "";
  const openSearch = () => {
    // The rail's native search field handles the shortcut.
    if (!props.visible || nativeRail) return false;
    if (workspace) {
      workspace.dispatch({
        type: "scroll",
        tab: "threads",
        offset: workspace.getScrollOffset("threads"),
      });
      workspace.dispatch({ type: "search", tab: "threads" });
    } else setLocalSearchOpen(true);
    return true;
  };
  const closeSearch = () => {
    setLocalSearchOpen(false);
    if (workspace) workspace.cancelSearch("threads");
    props.onQueryChange("");
  };
  useHardwareKeyboardCommand("focusSearch", openSearch);
  useHardwareBack(searching && props.visible && !nativeRail, () => {
    closeSearch();
    return true;
  });
  const duetActions = useDuetHomeActions();
  const openMachines = () => openSettings(navigation, "SettingsEnvironments");
  // The Duo's system rail already lists the sections and Settings beside the sidebar.
  const systemTabBar = useSystemWorkspaceTabBar();
  const settingsAction = {
    id: "settings",
    title: gt`Settings`,
    image: "gearshape",
    run: () => selectTab("settings"),
  };
  const actions: Array<{ id: string; title: string; image?: string; run: () => void }> = sidebar
    ? [
        ...duetActions,
        { id: "machines", title: gt`Environments`, image: "desktopcomputer", run: openMachines },
        ...(systemTabBar
          ? []
          : [
              ...tabs
                .filter((tab) => tab !== "threads")
                .map((tab) => ({
                  id: tab,
                  title: m(WORKSPACE_TAB_LABELS[tab]),
                  run: () => selectTab(tab),
                })),
              settingsAction,
            ]),
      ]
    : [...duetActions, settingsAction];
  const newLabel = gt`New`;
  const searchLabel = gt`Search threads`;
  const create = (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={newLabel}
      title={newLabel}
      actions={[
        { id: "thread", title: gt`New thread`, image: "square.and.pencil" },
        {
          id: "duet",
          title: gt`New Duet`,
          image: "person.crop.circle.badge.plus",
          attributes: { disabled: !canCreateDuet },
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "thread") startNewTask();
        if (nativeEvent.event === "duet") navigation.navigate("CaptainCreate");
      }}
    >
      <HomeRoundButton icon="square.and.pencil" label={newLabel} />
    </Menu>
  );
  const search = (
    <HomeRoundButton icon="magnifyingglass" label={searchLabel} onPress={openSearch} />
  );
  const profileLabel = sidebar ? gt`More actions` : gt`Profile and settings`;
  const profile = (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={profileLabel}
      title={profileLabel}
      actions={actions.map(({ id, title, image }) => ({ id, title, ...(image ? { image } : {}) }))}
      onPressAction={({ nativeEvent }) => actions.find(({ id }) => id === nativeEvent.event)?.run()}
    >
      <HomeRoundButton icon={sidebar ? "ellipsis" : "gearshape"} label={profileLabel} />
    </Menu>
  );
  const bottom = Math.max(safeArea.bottom, workspace?.bottomClearance ?? 0, 10);
  return (
    <View
      className="flex-1"
      style={{
        backgroundColor: columnSky ? undefined : tokens.background,
        paddingLeft: safeArea.left,
        paddingRight: safeArea.right,
      }}
    >
      {/* The column's sky owns this surface: a second sky doubles the wash, and an opaque
          root fill would hide the first. */}
      {columnSky ? null : <DuetSidebarSky visible={props.visible} />}
      {/* The sky fills the whole surface, so the status-bar inset pads the content, not the root. */}
      <View className="flex-1" style={{ paddingTop: Math.max(safeArea.top, 8) }}>
        {sidebar ? (
          <View className="flex-row items-center gap-2 px-3 py-1">
            <HomeRoundButton
              icon="sidebar.left"
              label={gt`Toggle sidebar`}
              onPress={togglePrimarySidebar}
            />
            <View className="flex-1" />
            {search}
            {create}
            {profile}
          </View>
        ) : null}
        {/* Duet Home hides the brand bar, so it shows a reconnecting or offline workspace here. */}
        <View
          className="items-center px-3"
          style={sidebar || nativeRail ? undefined : { paddingRight: 58 }}
        >
          <WorkspaceConnectionTitle brand={null} onPress={openMachines} />
        </View>
        {searching && !nativeRail ? (
          <View className="flex-row items-center gap-2 px-3 pb-2">
            <AppTextInput
              accessibilityLabel={searchLabel}
              placeholder={searchLabel}
              autoFocus={searchMode === undefined ? searchOpen : searchMode === "active"}
              onBlur={() => workspace?.dispatch({ type: "expand", tab: "threads" })}
              value={props.query}
              onChangeText={props.onQueryChange}
              className="min-h-[44px] flex-1 py-1"
            />
            <HomeRoundButton icon="xmark" label={gt`Close search`} onPress={closeSearch} />
          </View>
        ) : null}
        <View className="flex-1">
          <View
            className="flex-1"
            style={sidebar || searching || nativeRail ? undefined : { paddingRight: 58 }}
          >
            {props.children}
          </View>
          {!sidebar && !searching && !nativeRail ? (
            <>
              <View className="absolute right-2 top-[88px] gap-2">
                {create}
                {search}
              </View>
              <View className="absolute right-2 gap-2" style={{ bottom }}>
                {tabs.map((tab) => (
                  <HomeRoundButton
                    key={tab}
                    icon={
                      tab === "threads"
                        ? { ios: "text.bubble.fill", android: "chat_bubble" }
                        : NAVIGATION_TAB_ICONS[tab]
                    }
                    image={
                      Platform.OS === "ios"
                        ? tab === "pullRequests"
                          ? PULL_REQUEST_ICON
                          : tab === "issues"
                            ? ISSUE_ICON
                            : undefined
                        : undefined
                    }
                    label={m(WORKSPACE_TAB_LABELS[tab])}
                    selected={tab === "threads"}
                    onPress={() => selectTab(tab)}
                  />
                ))}
                <HomeRoundButton
                  icon="desktopcomputer"
                  label={gt`Environments`}
                  onPress={openMachines}
                />
                {profile}
              </View>
            </>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function useDuetHomeActions() {
  const gt = useGT();
  const navigation = useNavigation();
  return [
    {
      id: "tasks",
      title: gt`Duet tasks`,
      image: "list.number",
      run: () => navigation.navigate("CaptainTasks", {}),
    },
    {
      id: "duets",
      title: gt`Duets overview`,
      image: "square.grid.2x2",
      run: () => navigation.dispatch(StackActions.push("CaptainsOverview")),
    },
  ] as const;
}

/** Duet Home's compose and overflow menus for the Duo's native vertical bar. */
export function useDuetHomeRailMenus(): { readonly create: AppBarMenu; readonly more: AppBarMenu } {
  const gt = useGT();
  const navigation = useNavigation();
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const canCreateDuet = useCaptainCreateDestinations().length > 0;
  const actions = useDuetHomeActions();
  return {
    create: {
      title: gt`New`,
      icon: "square.and.pencil",
      items: [
        {
          id: "thread",
          title: gt`New thread`,
          icon: "square.and.pencil",
          onPress: startNewTask,
        },
        {
          id: "duet",
          title: gt`New Duet`,
          icon: "person.crop.circle.badge.plus",
          disabled: !canCreateDuet,
          onPress: () => navigation.navigate("CaptainCreate"),
        },
      ],
    },
    more: {
      title: gt`More actions`,
      icon: "ellipsis",
      items: [
        ...actions.map(({ id, title, image, run }) => ({ id, title, icon: image, onPress: run })),
        {
          id: "machines",
          title: gt`Environments`,
          icon: "desktopcomputer",
          onPress: () => openSettings(navigation, "SettingsEnvironments"),
        },
      ],
    },
  };
}

function HomeRoundButton(props: {
  readonly icon: AppSymbolName;
  readonly image?: number | undefined;
  readonly label: string;
  readonly selected?: boolean;
  readonly onPress?: () => void;
}) {
  const tokens = useDuetTokens();
  const content = props.image ? (
    <Image source={props.image} style={{ width: 20, height: 20, tintColor: tokens.foreground }} />
  ) : (
    <SymbolView name={props.icon} size={20} tintColor={tokens.foreground} />
  );
  const circle = (pressed: boolean) => (
    <View
      className="items-center justify-center rounded-full"
      style={{
        width: 38,
        height: 38,
        backgroundColor: pressed
          ? tokens.cardHover
          : props.selected
            ? tokens.cardActive
            : tokens.card,
      }}
    >
      {content}
    </View>
  );
  if (props.onPress === undefined) {
    return (
      <View className="items-center justify-center" style={ROUND_TARGET}>
        {circle(false)}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className="items-center justify-center"
      style={ROUND_TARGET}
    >
      {({ pressed }) => circle(pressed)}
    </Pressable>
  );
}
