import { useUser } from "@clerk/expo";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Image, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { Menu } from "../../components/ui/Menu";
import { usePaneRole } from "../../components/ui/Pane";
import { useHardwareBack } from "../../lib/backHandler";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useCaptainCreateDestinations } from "../captains/CaptainCreateSheet";
import { useDuetTokens } from "../captains/useDuetTokens";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useEnabledNavigationTabs,
} from "../layout/workspace/navigation-tabs";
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
  readonly machinesOnline: number;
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
  const actions: Array<{ id: string; title: string; image?: string; run: () => void }> = [
    ...duetActions,
    ...(sidebar
      ? tabs
          .filter((tab) => tab !== "threads")
          .map((tab) => ({
            id: tab,
            title: m(WORKSPACE_TAB_LABELS[tab]),
            run: () => selectTab(tab),
          }))
      : []),
    { id: "settings", title: gt("Settings"), image: "gearshape", run: () => selectTab("settings") },
  ];
  const newLabel = gt("New");
  const searchLabel = gt("Search threads");
  const create = (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={newLabel}
      title={newLabel}
      actions={[
        { id: "thread", title: gt("New thread"), image: "square.and.pencil" },
        {
          id: "duet",
          title: gt("New Duet"),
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
  const profileLabel = gt("Profile and settings");
  const profile = (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={profileLabel}
      title={profileLabel}
      actions={actions.map(({ id, title, image }) => ({ id, title, ...(image ? { image } : {}) }))}
      onPressAction={({ nativeEvent }) => actions.find(({ id }) => id === nativeEvent.event)?.run()}
    >
      {sidebar ? (
        hasCloudPublicConfig() ? (
          <SignedInHomeAccount />
        ) : (
          <HomeAccount />
        )
      ) : (
        <HomeRoundButton icon="gearshape" label={profileLabel} />
      )}
    </Menu>
  );
  const machineLabel = gt(
    "{count, plural, one {{count} machine online} other {{count} machines online}}",
    { count: props.machinesOnline },
  );
  const openMachines = () => openSettings(navigation, "SettingsEnvironments");
  const bottom = Math.max(safeArea.bottom, workspace?.bottomClearance ?? 0, 10);
  return (
    <View
      className="flex-1"
      style={{
        backgroundColor: tokens.background,
        paddingTop: Math.max(safeArea.top, 8),
        paddingLeft: safeArea.left,
        paddingRight: safeArea.right,
      }}
    >
      {sidebar ? (
        <View className="flex-row items-center gap-2 px-3 py-1">
          <HomeRoundButton
            icon="sidebar.left"
            label={gt("Toggle sidebar")}
            onPress={togglePrimarySidebar}
          />
          <View className="flex-1" />
          {search}
          {create}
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
          <HomeRoundButton icon="xmark" label={gt("Close search")} onPress={closeSearch} />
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
                label={gt("Machines")}
                onPress={openMachines}
              />
              {profile}
            </View>
          </>
        ) : null}
      </View>
      {sidebar ? (
        <View
          className="flex-row items-center justify-between gap-2 px-3 pt-1"
          style={{ paddingBottom: bottom }}
        >
          <View className="min-w-0 shrink">{profile}</View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={machineLabel}
            onPress={openMachines}
            className="min-h-[44px] shrink-0 flex-row items-center gap-1.5 rounded-full px-2"
            style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
          >
            <View
              className="size-1.5 rounded-full"
              style={{ backgroundColor: props.machinesOnline > 0 ? tokens.ready : tokens.icon }}
            />
            <Text className="font-t3-medium text-xs">
              {gt("{count, plural, one {{count} machine} other {{count} machines}}", {
                count: props.machinesOnline,
              })}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function useDuetHomeActions() {
  const gt = useGT();
  const navigation = useNavigation();
  return [
    {
      id: "inbox",
      title: gt("Inbox"),
      image: "bell.badge",
      run: () => navigation.navigate("CaptainsInbox"),
    },
    {
      id: "tasks",
      title: gt("Duet tasks"),
      image: "list.number",
      run: () => navigation.navigate("CaptainTasks", {}),
    },
    {
      id: "duets",
      title: gt("Duets overview"),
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
      title: gt("New"),
      icon: "square.and.pencil",
      items: [
        {
          id: "thread",
          title: gt("New thread"),
          icon: "square.and.pencil",
          onPress: startNewTask,
        },
        {
          id: "duet",
          title: gt("New Duet"),
          icon: "person.crop.circle.badge.plus",
          disabled: !canCreateDuet,
          onPress: () => navigation.navigate("CaptainCreate"),
        },
      ],
    },
    more: {
      title: gt("More actions"),
      icon: "ellipsis",
      items: [
        ...actions.map(({ id, title, image, run }) => ({ id, title, icon: image, onPress: run })),
        {
          id: "machines",
          title: gt("Machines"),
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

function SignedInHomeAccount() {
  const { user } = useUser();
  return <HomeAccount name={user?.fullName ?? user?.username ?? undefined} />;
}

function HomeAccount(props: { readonly name?: string | undefined }) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const initials = props.name
    ?.trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <View className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1.5">
      <View
        className="size-[44px] items-center justify-center rounded-full"
        style={{ backgroundColor: tokens.card }}
      >
        {initials ? (
          <Text className="font-t3-semibold text-xs">{initials}</Text>
        ) : (
          <SymbolView name="gearshape" size={23} tintColor={tokens.foreground} />
        )}
      </View>
      <Text className="min-w-0 shrink font-t3-medium text-sm" numberOfLines={1}>
        {props.name ?? gt("Settings")}
      </Text>
    </View>
  );
}
