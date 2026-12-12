import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomSet } from "@effect/atom-react";
import { useEffect } from "react";
import { Platform, View } from "react-native";

import { useBarInset } from "../../components/ui/useBarInset";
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
import type { Captain, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";

import { duetOverflowMenu } from "../captains/duetConversationMenu";
import { useCaptainHeaderActions } from "../captains/useCaptainHeaderActions";
import { useDuetCrewOf } from "../captains/useDuetCrewOf";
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
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly conversationCaptain?: Captain | null;
  readonly thread?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
  readonly onOpenDuetProfile?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const profile = props.conversationCaptain ?? null;
  const isPrimaryConversation = profile?.primaryThreadId === props.thread?.threadId;
  const captain = useCaptainHeaderActions(isPrimaryConversation ? null : (props.thread ?? null));
  const captainActions = captain.actions;
  const fileActions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  const navigation = useNavigation();
  const environmentLabel = serverConfig?.environment.label ?? null;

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
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [...captainActions, ...fileActions];
  if (profile === null && props.hasSubagents && props.onOpenAgentsInspector) {
    actions.push({
      accessibilityLabel: gt`Agents`,
      icon: "person.2",
      selected: agentsVisible,
      separateBackground: false,
      onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
    });
  }

  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  const crewOf = useDuetCrewOf(props.thread ?? null);
  const crewLabel = crewOf ? gt`Solo for ${{ name: crewOf.name }}` : null;
  if (profile !== null && thread !== undefined && workspaceMenu !== null) {
    return (
      <DuetConversationHeader
        thread={thread}
        captain={profile}
        workspaceMenu={workspaceMenu}
        actions={captainActions}
        onBack={goBack}
        onOpenDuetProfile={props.onOpenDuetProfile}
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
        subtitleAccent={props.subtitleAccent}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt`Return to chat`,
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
  readonly onOpenDuetProfile?: (() => void) | undefined;
  readonly onReturnToThread?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { thread, captain } = props;
  const setWorkspaceMenu = useAtomSet(
    duetProfileWorkspaceMenuAtom(scopedThreadKey(thread.environmentId, thread.threadId)),
  );
  const { needsInput: solosNeedingInput, working: workingSolos } = useDuetSoloCounts(
    thread,
    captain,
  );
  const top = useBarInset();
  const hasRightRail = isDuoDevice(useDeviceType());
  const profileLabel = gt`${{ name: captain.name }} profile`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes workspace actions for the inspector, which may open from outside the header
  useEffect(() => {
    setWorkspaceMenu(props.workspaceMenu);
  }, [setWorkspaceMenu, props.workspaceMenu]);
  const openProfile = () => {
    if (props.onOpenDuetProfile) {
      props.onOpenDuetProfile();
      return;
    }
    navigation.navigate("CaptainBrief", {
      environmentId: String(thread.environmentId),
      captainId: String(captain.id),
      conversationThreadId: String(thread.threadId),
    });
  };
  const overflow = (
    <DuetProfileRoundButton icon="ellipsis" label={profileLabel} onPress={openProfile} />
  );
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
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        trailing={
          Platform.OS === "ios" ? undefined : <View className="flex-row gap-2">{overflow}</View>
        }
      />
      {Platform.OS === "ios" ? (
        <>
          <NativeStackScreenOptions
            options={{
              headerTitle: "",
              // Keep UIKit's Back item for interactive pops, with the same single-step action.
              headerBackTitle: gt`Back`,
              headerBackButtonMenuEnabled: false,
              unstable_headerSubtitle: undefined,
            }}
          />
          <Toolbar placement="bottom">
            <Toolbar.Spacer flexible />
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
