import { useAtomSet } from "@effect/atom-react";
import { Keyboard, Platform, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import { AppText } from "../../components/ui/AppText";
import { useBarInset } from "../../components/ui/useBarInset";
import { useDuetTokens } from "../captains/useDuetTokens";
import { SymbolView } from "../../components/ui/AppSymbol";
import { DuetConversationHero } from "./DuetConversationHero";
import { Toolbar } from "../../components/ui/Toolbar";
import { useDeviceType } from "../../native/native-layout-metrics";
import { isDuoDevice } from "../../lib/device-type";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  DuetProfileRoundButton,
  duetProfileWorkspaceMenuAtom,
} from "../captains/DuetProfileChrome";
import { useDuetSoloCounts } from "../captains/useDuetSolos";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import type { Captain, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";

import { duetOverflowMenu } from "../captains/duetConversationMenu";
import { useCaptainHeaderActions } from "../captains/useCaptainHeaderActions";
import { useDuetCrewOf } from "../captains/useDuetCrewOf";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly conversationCaptain?: Captain | null;
  readonly thread?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const profile = props.conversationCaptain ?? null;
  const isPrimaryConversation = profile?.primaryThreadId === props.thread?.threadId;
  const captain = useCaptainHeaderActions(isPrimaryConversation ? null : (props.thread ?? null));
  const captainActions = captain.actions;
  const fileActions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt("Close files") : gt("Open files"),
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  const navigation = useNavigation();
  const serverConfig = useEnvironmentServerConfig(props.thread?.environmentId ?? null);
  const environmentLabel =
    useEnvironments().environments.find(
      (environment) => environment.environmentId === props.thread?.environmentId,
    )?.label ?? null;

  const thread = props.thread;
  const workspaceMenu =
    profile !== null && thread !== undefined
      ? duetOverflowMenu(
          {
            environmentLabel,
            terminal: terminalMenu,
            onOpenBrowser:
              serverConfig?.environment.capabilities.serverBrowser === true
                ? () => navigation.navigate("ThreadBrowserPreview", thread)
                : null,
            diff:
              gitMenu?.items.find((item) => item.id === "git-review" && "onPress" in item) ?? null,
            files:
              fileActions[0] === undefined
                ? null
                : {
                    id: "files",
                    title: fileActions[0].accessibilityLabel,
                    icon: "folder",
                    disabled: fileActions[0].disabled,
                    onPress: fileActions[0].onPress,
                  },
          },
          m,
        )
      : null;
  const actions = [...captainActions, ...fileActions];
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  const crewOf = useDuetCrewOf(props.thread ?? null);
  const crewLabel = crewOf ? gt("Solo for {name}", { name: crewOf.name }) : null;
  if (profile !== null && thread !== undefined && workspaceMenu !== null) {
    return (
      <DuetConversationHeader
        thread={thread}
        captain={profile}
        workspaceMenu={workspaceMenu}
        actions={captainActions}
        onBack={goBack}
        onReturnToThread={props.onReturnToThread}
      />
    );
  }
  return (
    <>
      <AppBar
        title={props.title}
        subtitle={
          crewLabel === null
            ? props.subtitle
            : [crewLabel, props.subtitle].filter(Boolean).join(" · ")
        }
        onBackToList={goBack}
        onCompose={props.draft ? undefined : startNewTask}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt("Return to chat"),
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        actions={actions}
        menus={menus}
        hideBottomBorder
      />
      {Platform.OS === "ios" ? (
        <NativeStackScreenOptions
          options={{ headerTitle: undefined, headerTitleAlign: undefined }}
        />
      ) : null}
    </>
  );
}

function DuetConversationHeader(props: {
  readonly thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly captain: Captain;
  readonly workspaceMenu: AppBarMenu;
  readonly actions: ReadonlyArray<AppBarAction>;
  readonly onBack: () => void;
  readonly onReturnToThread?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { thread, captain } = props;
  const setWorkspaceMenu = useAtomSet(
    duetProfileWorkspaceMenuAtom(scopedThreadKey(thread.environmentId, thread.threadId)),
  );
  const {
    active: soloCount,
    needsInput: solosNeedingInput,
    working: workingSolos,
  } = useDuetSoloCounts(thread, captain);
  const top = useBarInset();
  const hasRightRail = isDuoDevice(useDeviceType());
  const tokens = useDuetTokens();
  const profileLabel = gt("{name} profile", { name: captain.name });
  const solosLabel = gt("{count, plural, one {{count} active Solo} other {{count} active Solos}}", {
    count: soloCount,
  });
  const solosAccessibilityLabel =
    solosNeedingInput > 0
      ? gt("{solos}, {count, plural, one {{count} needs you} other {{count} need you}}", {
          solos: solosLabel,
          count: solosNeedingInput,
        })
      : solosLabel;
  const openProfile = () => {
    setWorkspaceMenu(props.workspaceMenu);
    navigation.navigate("CaptainBrief", {
      environmentId: String(thread.environmentId),
      captainId: String(captain.id),
      conversationThreadId: String(thread.threadId),
    });
  };
  // The Solos count opens the active Solos; the profile stays one tap away behind "•••".
  const openSolos = () => {
    if (soloCount === 0) {
      openProfile();
      return;
    }
    Keyboard.dismiss();
    navigation.navigate("ThreadAgents", {
      environmentId: thread.environmentId,
      threadId: thread.threadId,
    });
  };
  const solos = (
    <View className="relative">
      <DuetProfileRoundButton
        icon="person.2"
        label={solosAccessibilityLabel}
        onPress={openSolos}
        content={
          <View className="flex-row items-center gap-0.5">
            <SymbolView name="person.2" size={13} tintColor={tokens.foreground} />
            <AppText className="font-t3-semibold text-xs">{soloCount}</AppText>
          </View>
        }
      />
      {solosNeedingInput > 0 ? (
        <View
          pointerEvents="none"
          className="absolute -right-0.5 -top-0.5 min-w-4 items-center rounded-full px-0.5"
          style={{ backgroundColor: tokens.needsInput }}
        >
          <AppText
            allowFontScaling={false}
            className="font-t3-bold text-[10px]"
            style={{ color: tokens.badgeForeground }}
          >
            {solosNeedingInput}
          </AppText>
        </View>
      ) : null}
    </View>
  );
  const overflow = (
    <DuetProfileRoundButton icon="ellipsis" label={profileLabel} onPress={openProfile} />
  );
  const solosIcon =
    soloCount <= 50 ? `${soloCount}.circle${solosNeedingInput > 0 ? ".fill" : ""}` : "person.2";
  const solosTint = solosNeedingInput > 0 ? tokens.needsInputText : undefined;
  return (
    <>
      <AppBar
        title=""
        onBackToList={props.onBack}
        sidebarToggleInRail
        actions={props.actions}
        hideBottomBorder
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt("Return to chat"),
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        trailing={
          Platform.OS === "ios" ? undefined : (
            <View className="flex-row gap-2">
              {solos}
              {overflow}
            </View>
          )
        }
      />
      {Platform.OS === "ios" ? (
        <>
          <NativeStackScreenOptions
            options={{
              headerTitle: "",
              // Keep UIKit's Back item for interactive pops, with the same single-step action.
              headerBackTitle: gt("Back"),
              headerBackButtonMenuEnabled: false,
              unstable_headerSubtitle: undefined,
            }}
          />
          <Toolbar placement="bottom">
            <Toolbar.Spacer flexible />
            {hasRightRail && soloCount === 0 ? null : (
              <Toolbar.Button
                accessibilityLabel={solosAccessibilityLabel}
                axisBehavior="verticalPreferred"
                icon={solosIcon}
                tintColor={solosTint}
                onPress={openSolos}
              />
            )}
            <Toolbar.Button
              accessibilityLabel={profileLabel}
              axisBehavior="verticalPreferred"
              icon="ellipsis"
              separateBackground={!hasRightRail}
              onPress={openProfile}
            />
          </Toolbar>
        </>
      ) : null}
      <DuetConversationHero
        captain={captain}
        thread={thread}
        workingSolos={workingSolos}
        solosNeedingInput={solosNeedingInput}
        top={top}
        onPress={openProfile}
      />
    </>
  );
}
