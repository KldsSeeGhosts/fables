import { useAtomSet } from "@effect/atom-react";
import { Platform, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";
import { useEffect } from "react";
import { useScreenOptionsWriter } from "../../native/StackHeader";

import { AppText } from "../../components/ui/AppText";
import { Toolbar } from "../../components/ui/Toolbar";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { DuetCreature } from "../captains/DuetCreature";
import {
  DuetProfileRoundButton,
  DuetProfileStatusLine,
  duetProfileWorkspaceMenuAtom,
  useDuetProfileStatus,
} from "../captains/DuetProfileChrome";
import { useCaptainOfThread } from "../captains/useCaptainsDirectory";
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
  /** A Captain's conversation adds its Brief and Tasks. */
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
  const profile = useCaptainOfThread(
    props.thread?.environmentId ?? null,
    props.thread?.threadId ?? null,
  );
  const captain = useCaptainHeaderActions(profile === null ? (props.thread ?? null) : null);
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
        machine={environmentLabel ?? undefined}
        workspaceMenu={workspaceMenu}
        onBack={goBack}
        onReturnToThread={props.onReturnToThread}
      />
    );
  }
  return (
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
  );
}

function DuetConversationHeader(props: {
  readonly thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly captain: Captain;
  readonly machine: string | undefined;
  readonly workspaceMenu: AppBarMenu;
  readonly onBack: () => void;
  readonly onReturnToThread?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const writeScreenOptions = useScreenOptionsWriter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the workspace can reuse the same route key when it selects an ordinary thread
  useEffect(
    () => () => {
      if (Platform.OS === "ios")
        writeScreenOptions?.({ headerTitle: undefined, headerTitleAlign: undefined });
    },
    [writeScreenOptions],
  );
  const { thread, captain } = props;
  const setWorkspaceMenu = useAtomSet(
    duetProfileWorkspaceMenuAtom(scopedThreadKey(thread.environmentId, thread.threadId)),
  );
  const status = useDuetProfileStatus(thread.environmentId, captain, props.machine);
  const title = (
    <View className="min-w-0 shrink flex-row items-center gap-2.5">
      <DuetCreature captain={captain} size={28} state={status.state} />
      <View className="min-w-0 shrink">
        <AppText numberOfLines={1} className="font-t3-semibold" style={{ fontSize: 16.5 }}>
          {captain.name}
        </AppText>
        <DuetProfileStatusLine label={status.label} dot={status.dot} size={12.5} />
      </View>
    </View>
  );
  const button = (
    <DuetProfileRoundButton
      icon="ellipsis"
      label={gt("{name} profile", { name: captain.name })}
      onPress={() => {
        setWorkspaceMenu(props.workspaceMenu);
        navigation.navigate("CaptainBrief", {
          environmentId: String(thread.environmentId),
          captainId: String(captain.id),
          conversationThreadId: String(thread.threadId),
        });
      }}
    />
  );
  return (
    <>
      <AppBar
        title={captain.name}
        titleContent={title}
        onBackToList={props.onBack}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt("Return to chat"),
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        trailing={Platform.OS === "ios" ? <Toolbar.Custom>{button}</Toolbar.Custom> : button}
      />
      {Platform.OS === "ios" ? (
        <NativeStackScreenOptions
          options={{
            headerTitle: () => title,
            headerTitleAlign: "left",
            unstable_headerSubtitle: undefined,
          }}
          optionsVersion={[
            captain.id,
            captain.name,
            captain.avatar,
            status.state,
            status.label,
            status.dot,
          ]}
        />
      ) : null}
    </>
  );
}
