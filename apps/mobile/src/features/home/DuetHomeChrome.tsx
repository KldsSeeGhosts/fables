import { useUser } from "@clerk/expo";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { usePaneRole } from "../../components/ui/Pane";
import { useHardwareBack } from "../../lib/backHandler";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useCaptainCreateDestinations } from "../captains/CaptainCreateSheet";
import { useDuetTokens } from "../captains/useDuetTokens";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import {
  WORKSPACE_TAB_LABELS,
  useEnabledNavigationTabs,
} from "../layout/workspace/navigation-tabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";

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
  const tabs = useEnabledNavigationTabs().filter((tab) => tab !== "threads");
  const { startNewTask, togglePrimarySidebar } = useAdaptiveWorkspaceLayout();
  const sidebar = usePaneRole() === "sidebar";
  const canCreateDuet = useCaptainCreateDestinations().length > 0;
  const insets = useSafeAreaInsets();
  const column = useNativeColumnLayoutMetrics();
  const safeArea = column?.safeArea ?? insets;
  const [localSearchOpen, setLocalSearchOpen] = useState(false);
  const searchMode = useWorkspaceTabsSelector((state) => state.tabs.threads.searchMode);
  const searchOpen = searchMode === undefined ? localSearchOpen : searchMode !== "resting";
  const searching = searchOpen || props.query !== "";
  const openSearch = () => {
    if (!props.visible) return false;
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
  useHardwareBack(searching && props.visible, () => {
    closeSearch();
    return true;
  });
  const actions: Array<{ id: string; title: string; image?: string; run: () => void }> = [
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
    ...tabs.map((tab) => ({
      id: tab,
      title: m(WORKSPACE_TAB_LABELS[tab]),
      run: () => selectTab(tab),
    })),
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
      <HomeRoundButton icon="plus" label={newLabel} />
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
      {hasCloudPublicConfig() ? (
        <SignedInHomeAccount expanded={sidebar} />
      ) : (
        <HomeAccount expanded={sidebar} />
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
      {searching ? (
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
        <View className="flex-1" style={sidebar || searching ? undefined : { paddingRight: 58 }}>
          {props.children}
        </View>
        {!sidebar && !searching ? (
          <>
            <View className="absolute right-2 top-[88px] gap-2">
              {create}
              {search}
            </View>
            <View className="absolute right-2 gap-2" style={{ bottom }}>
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

function HomeRoundButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress?: () => void;
}) {
  const tokens = useDuetTokens();
  const content = <SymbolView name={props.icon} size={20} tintColor={tokens.foreground} />;
  const className = "size-[44px] items-center justify-center rounded-full";
  if (props.onPress === undefined) {
    return (
      <View className={className} style={{ backgroundColor: tokens.card }}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className={className}
      style={({ pressed }) => ({ backgroundColor: pressed ? tokens.cardHover : tokens.card })}
    >
      {content}
    </Pressable>
  );
}

function SignedInHomeAccount(props: { readonly expanded: boolean }) {
  const { user } = useUser();
  return <HomeAccount {...props} name={user?.fullName ?? user?.username ?? undefined} />;
}

function HomeAccount(props: { readonly expanded: boolean; readonly name?: string | undefined }) {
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
          <SymbolView name="person.crop.circle" size={23} tintColor={tokens.foreground} />
        )}
      </View>
      {props.expanded ? (
        <Text className="min-w-0 shrink font-t3-medium text-sm" numberOfLines={1}>
          {props.name ?? gt("Settings")}
        </Text>
      ) : null}
    </View>
  );
}
