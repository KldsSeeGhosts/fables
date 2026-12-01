import { useAtomSet } from "@effect/atom-react";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import { AppText } from "../../components/ui/AppText";
import { useBarInset } from "../../components/ui/useBarInset";
import { useDuetTokens } from "../captains/useDuetTokens";
import { SymbolView } from "../../components/ui/AppSymbol";
import { DuetConversationHero } from "./DuetConversationHero";
import { Toolbar } from "../../components/ui/Toolbar";
import { Menu } from "../../components/ui/Menu";
import { useDeviceType } from "../../native/native-layout-metrics";
import { isDuoDevice } from "../../lib/device-type";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  DuetProfileRoundButton,
  duetProfileWorkspaceMenuAtom,
  useDuetProfileStatus,
} from "../captains/DuetProfileChrome";
import { useCaptainOfThread } from "../captains/useCaptainsDirectory";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import type { Captain, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { CaptainPeerControls, useUnreadCaptainPeerMessages } from "./CaptainPeerControls";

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

const UNREAD_ELLIPSIS = require("../../../assets/icons/duet-ellipsis-unread.png");
const UNREAD_DOT = require("../../../assets/icons/duet-note-unread.png");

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
        workspaceMenu={workspaceMenu}
        peerMessagingEnabled={serverConfig?.environment.capabilities.captainPeerMessaging === true}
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
  readonly peerMessagingEnabled: boolean;
  readonly onBack: () => void;
  readonly onReturnToThread?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { thread, captain } = props;
  const threadKey = scopedThreadKey(thread.environmentId, thread.threadId);
  const setWorkspaceMenu = useAtomSet(duetProfileWorkspaceMenuAtom(threadKey));
  const notesTarget = props.peerMessagingEnabled ? { ...thread, captainId: captain.id } : null;
  const hasUnreadNotes = useUnreadCaptainPeerMessages(notesTarget).length > 0;
  const [notesOpenFor, setNotesOpenFor] = useState<string | null>(null);
  if (notesOpenFor !== null && (notesTarget === null || notesOpenFor !== threadKey)) {
    setNotesOpenFor(null);
  }
  const openNotes = () => setNotesOpenFor(threadKey);
  const status = useDuetProfileStatus(thread.environmentId, captain);
  const top = useBarInset();
  const hasRightRail = isDuoDevice(useDeviceType());
  const tokens = useDuetTokens();
  const profileLabel = gt("{name} profile", { name: captain.name });
  const solosLabel = gt("{count, plural, one {{count} active Solo} other {{count} active Solos}}", {
    count: status.count,
  });
  const solosAccessibilityLabel =
    status.attention > 0
      ? gt("{solos}, {count, plural, one {{count} needs you} other {{count} need you}}", {
          solos: solosLabel,
          count: status.attention,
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
  const solos = (
    <View className="relative">
      <DuetProfileRoundButton
        icon="person.2"
        label={solosAccessibilityLabel}
        onPress={openProfile}
        content={
          <View className="flex-row items-center gap-0.5">
            <SymbolView name="person.2" size={13} tintColor={tokens.foreground} />
            <AppText className="font-t3-semibold text-xs">{status.count}</AppText>
          </View>
        }
      />
      {status.attention > 0 ? (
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
            {status.attention}
          </AppText>
        </View>
      ) : null}
    </View>
  );
  const overflowLabel = hasUnreadNotes ? gt("More actions, unread notes") : gt("More actions");
  const overflow =
    notesTarget === null ? (
      <DuetProfileRoundButton icon="ellipsis" label={profileLabel} onPress={openProfile} />
    ) : (
      <Menu
        accessibilityLabel={overflowLabel}
        actions={[
          { id: "profile", title: gt("Duet profile"), image: "person.crop.circle" },
          {
            id: "duet-notes",
            title: gt("Duet notes"),
            image: hasUnreadNotes ? "circle.fill" : "square.and.pencil",
          },
        ]}
        onPressAction={({ nativeEvent }) =>
          nativeEvent.event === "duet-notes" ? openNotes() : openProfile()
        }
      >
        <View
          className="size-[44px] items-center justify-center rounded-full"
          style={{ backgroundColor: tokens.card }}
        >
          <SymbolView name="ellipsis" size={19} tintColor={tokens.foreground} />
          {hasUnreadNotes ? (
            <View
              className="absolute right-2.5 top-2.5 size-1.5 rounded-full"
              style={{ backgroundColor: tokens.foreground }}
            />
          ) : null}
        </View>
      </Menu>
    );
  const solosIcon =
    status.count <= 50
      ? `${status.count}.circle${status.attention > 0 ? ".fill" : ""}`
      : "person.2";
  const solosTint = status.attention > 0 ? tokens.needsInputText : undefined;
  return (
    <>
      <AppBar
        title=""
        onBackToList={props.onBack}
        labelBackButton
        sidebarToggleInRail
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
            options={{ headerTitle: "", unstable_headerSubtitle: undefined }}
          />
          <Toolbar placement="bottom">
            <Toolbar.Spacer flexible />
            {hasRightRail ? null : (
              <Toolbar.Button
                accessibilityLabel={solosAccessibilityLabel}
                axisBehavior="verticalPreferred"
                icon={solosIcon}
                tintColor={solosTint}
                onPress={openProfile}
              />
            )}
            {notesTarget === null ? (
              <Toolbar.Button
                accessibilityLabel={profileLabel}
                axisBehavior="verticalPreferred"
                icon="ellipsis"
                separateBackground={!hasRightRail}
                onPress={openProfile}
              />
            ) : (
              <Toolbar.Menu
                accessibilityLabel={overflowLabel}
                axisBehavior="verticalPreferred"
                icon={hasUnreadNotes ? { type: "image", source: UNREAD_ELLIPSIS } : "ellipsis"}
                separateBackground={!hasRightRail}
              >
                <Toolbar.MenuAction icon="person.crop.circle" onPress={openProfile}>
                  {gt("Duet profile")}
                </Toolbar.MenuAction>
                <Toolbar.MenuAction
                  icon={hasUnreadNotes ? { type: "image", source: UNREAD_DOT } : "note.text"}
                  onPress={openNotes}
                >
                  {gt("Duet notes")}
                </Toolbar.MenuAction>
              </Toolbar.Menu>
            )}
          </Toolbar>
        </>
      ) : null}
      <DuetConversationHero captain={captain} status={status} top={top} onPress={openProfile} />
      {notesTarget ? (
        <CaptainPeerControls
          key={threadKey}
          {...notesTarget}
          inbox={{
            open: notesOpenFor === threadKey,
            onOpenChange: (open) => setNotesOpenFor(open ? threadKey : null),
          }}
        />
      ) : null}
    </>
  );
}
