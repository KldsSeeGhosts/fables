import { useAtomValue } from "@effect/atom-react";
import { captainDocument } from "@t3tools/client-runtime/state/captains";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  captainDigestMarkdownExcerpt,
  captainDigestNewSection,
} from "@t3tools/client-runtime/state/captain-digest";
import { AuthOrchestrationReadScope, CaptainId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { NightSkyScrollView } from "./NightSkyScrollView";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useSheetStackOptions } from "../layout/nested-stacks";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  DuetBriefBody,
  DuetNewConversationButton,
  DuetProfileLineage,
  DuetProfileEditor,
  DuetProfileLibrary,
  type DuetLibraryFocus,
} from "./DuetBriefBody";
import { DuetDetailsBand } from "./DuetDetailsBand";
import { ProfileCard, ProfileRow } from "./DuetProfileRows";
import { duetProfileWorkspaceMenuAtom, DuetProfileRoundButton } from "./DuetProfileChrome";
import { useCaptainEnvironments } from "./useCaptainsDirectory";
import { useDuetTokens } from "./useDuetTokens";

// This stack installs its own iOS pop-gesture delegate so the profile can draw its headers.
const ProfileStack = createNativeStackNavigator<{ Profile: undefined; Lineage: undefined }>();

export type CaptainProfilePage = "library" | "edit";

export type CaptainBriefParams = {
  readonly environmentId: string;
  readonly captainId: string;
  readonly conversationThreadId?: string;
  readonly page?: CaptainProfilePage;
  readonly document?: DuetLibraryFocus;
  /** Opens on Lineage, where finished Solos are listed. */
  readonly lineage?: boolean;
  /** The compact Agents inspector had to close before presenting this sheet. */
  readonly returnToAgents?: boolean;
};

export function CaptainBriefSheet({ route }: StaticScreenProps<CaptainBriefParams>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const tokens = useDuetTokens();
  const stackOptions = useSheetStackOptions();
  const page = route.params.page;
  const menu = useAtomValue(
    duetProfileWorkspaceMenuAtom(
      `${route.params.environmentId}:${route.params.conversationThreadId ?? ""}`,
    ),
  );
  const document = route.params.document;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const captainId = CaptainId.make(route.params.captainId);
  const host = useEnvironments().environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  const hostAvailable = host?.connection.phase === "connected";
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const readDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const canUpdate = useAtomValue(serverEnvironment.updateCaptain.permissionAtom(environmentId));
  const directory = useCaptainEnvironments(environmentId);
  const live = useEnvironmentQuery(
    canRead ? serverEnvironment.captainsLive({ environmentId, input: { captainId } }) : null,
  );
  const captain = (live.data?.captains ?? directory[0]?.captains)?.find(
    (candidate) => candidate.id === captainId,
  );
  const editable =
    captain !== undefined && captain.archivedAt === null && hostAvailable && canUpdate;
  const push = (next: CaptainProfilePage, focus?: DuetLibraryFocus) =>
    navigation.dispatch(
      StackActions.push("CaptainBrief", {
        ...route.params,
        page: next,
        ...(focus === undefined ? {} : { document: focus }),
      }),
    );
  const libraryTitle =
    document === "AGENTS.md"
      ? gt({ context: "Duet document" })`Instructions`
      : document === "NOTES.md"
        ? gt({ context: "Duet document" })`Notes`
        : document === "memories"
          ? gt({ context: "Duet document" })`Memories`
          : document === "DIGEST.md"
            ? gt({ context: "Duet document" })`Digest`
            : document === "CREW.md"
              ? gt({ context: "Duet document" })`Crew`
              : document === "files"
                ? gt`Files`
                : gt({ context: "Duet profile tab" })`Library`;
  const title =
    page === "library"
      ? libraryTitle
      : page === "edit"
        ? gt`Edit profile`
        : gt({ context: "noun, a Duet's profile" })`Profile`;
  const unavailable = readDenied
    ? gt`You cannot read Duets in this environment.`
    : !hostAvailable
      ? gt`This host is unavailable.`
      : live.error !== null && live.data === null
        ? live.error
        : live.data !== null && captain === undefined
          ? gt`This Duet no longer exists.`
          : null;
  if (page === undefined && captain !== undefined) {
    const closeSheet = () => navigation.goBack();
    const conversationId = route.params.conversationThreadId;
    const earlier = captain.earlierThreadIds.find((threadId) => threadId === conversationId);
    const agentWorkThread =
      canRead && hostAvailable
        ? scopeThreadRef(environmentId, earlier ?? captain.primaryThreadId)
        : null;
    return (
      <ProfileStack.Navigator
        initialRouteName={route.params.lineage ? "Lineage" : "Profile"}
        screenOptions={{ ...stackOptions, headerShown: false }}
      >
        <ProfileStack.Screen name="Profile">
          {({ navigation: profileNavigation }) => (
            <GestureHandlerRootView style={{ flex: 1, backgroundColor: tokens.background }}>
              <DuetDetailsBand />
              <View className="min-h-[54px] flex-row items-center justify-between px-3 pt-1">
                <DuetProfileRoundButton icon="xmark" label={gt`Close`} onPress={closeSheet} />
                {editable ? (
                  <DuetProfileRoundButton
                    icon="slider.horizontal.3"
                    label={gt`Edit profile`}
                    onPress={() => push("edit")}
                  />
                ) : null}
              </View>
              <NightSkyScrollView
                className="flex-1"
                contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 8 }}
              >
                <DuetBriefBody
                  environmentId={environmentId}
                  captain={captain}
                  machine={host?.label}
                  hostAvailable={hostAvailable}
                  agentWorkThread={agentWorkThread}
                  editable={editable}
                  menu={menu}
                  hasCrew={
                    (captainDocument(live.data, captainId, "CREW.md")?.content.trim() ?? "") !== ""
                  }
                  onOpenLibrary={(focus) => push("library", focus)}
                  onEdit={() => push("edit")}
                  onOpenLineage={() => profileNavigation.dispatch(StackActions.push("Lineage"))}
                  closeSheet={closeSheet}
                />
              </NightSkyScrollView>
              <View style={{ paddingBottom: Math.max(insets.bottom, 10) }}>
                <DuetNewConversationButton
                  environmentId={environmentId}
                  captain={captain}
                  hostAvailable={hostAvailable}
                />
              </View>
            </GestureHandlerRootView>
          )}
        </ProfileStack.Screen>
        <ProfileStack.Screen name="Lineage">
          {({ navigation: profileNavigation }) => (
            <View className="flex-1" style={{ backgroundColor: tokens.background }}>
              <View className="min-h-[54px] flex-row items-center gap-3 px-3 pt-1">
                <DuetProfileRoundButton
                  icon="chevron.left"
                  label={gt`Back`}
                  onPress={() => {
                    // canGoBack() also counts the parent stack, which would close the sheet.
                    if (profileNavigation.getState().index > 0) profileNavigation.goBack();
                    else if (route.params.returnToAgents && route.params.conversationThreadId) {
                      navigation.dispatch(
                        StackActions.replace("ThreadAgents", {
                          environmentId,
                          threadId: ThreadId.make(route.params.conversationThreadId),
                        }),
                      );
                    } else navigation.goBack();
                  }}
                />
                <Text
                  accessibilityRole="header"
                  className="flex-1 text-center font-t3-semibold text-base"
                >
                  {gt({ context: "Duet profile link to every Solo it delegated" })`History`}
                </Text>
                <View className="w-[44px]" />
              </View>
              <NightSkyScrollView
                className="flex-1"
                contentContainerStyle={{
                  paddingHorizontal: 14,
                  paddingBottom: Math.max(insets.bottom, 20),
                }}
              >
                <View className="pt-2">
                  <ProfileCard>
                    <ProfileRow
                      icon="list.number"
                      label={gt`All tasks`}
                      onPress={() =>
                        navigation.navigate("CaptainTasks", {
                          environmentId: String(environmentId),
                          captainId: String(captain.id),
                          conversationThreadId: String(captain.primaryThreadId),
                          initialRange: "all",
                        })
                      }
                    />
                  </ProfileCard>
                </View>
                <DuetProfileLineage
                  captain={captain}
                  environmentId={environmentId}
                  hostAvailable={hostAvailable}
                  machine={host?.label}
                  closeSheet={closeSheet}
                />
              </NightSkyScrollView>
            </View>
          )}
        </ProfileStack.Screen>
      </ProfileStack.Navigator>
    );
  }
  return (
    <View collapsable={false} className="flex-1" style={{ backgroundColor: tokens.background }}>
      <View className="min-h-[60px] flex-row items-center gap-3 px-3 pt-2">
        <DuetProfileRoundButton
          icon={page === undefined ? "xmark" : "chevron.left"}
          label={page === undefined ? gt`Close` : gt`Back`}
          onPress={() => navigation.goBack()}
        />
        <View className="min-w-0 flex-1">
          {page === undefined ? null : (
            <Text accessibilityRole="header" className="font-t3-semibold text-base">
              {title}
            </Text>
          )}
        </View>
      </View>
      <NightSkyScrollView
        className="flex-1"
        automaticallyAdjustKeyboardInsets={page === "edit"}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingBottom: Math.max(insets.bottom, 20) + 8,
        }}
      >
        {captain === undefined ? (
          <Text className="py-8 text-center text-sm text-foreground-muted">
            {unavailable ?? gt`Loading the brief…`}
          </Text>
        ) : page === "library" ? (
          <ProfileLibraryDocuments
            environmentId={environmentId}
            captainId={captainId}
            live={live.data}
            name={captain.name}
            captain={captain}
            document={document}
          />
        ) : page === "edit" ? (
          <DuetProfileEditor environmentId={environmentId} captain={captain} editable={editable} />
        ) : null}
      </NightSkyScrollView>
    </View>
  );
}

function ProfileLibraryDocuments(props: {
  readonly environmentId: EnvironmentId;
  readonly captainId: CaptainId;
  readonly live: Parameters<typeof captainDocument>[0];
  readonly name: string;
  readonly captain: Parameters<typeof DuetProfileLibrary>[0]["captain"];
  readonly document: DuetLibraryFocus | undefined;
}) {
  const markdownStyle = useMarkdownPreviewStyles().nativeTextStyle;
  const { live, captainId } = props;
  const captain = live?.captains.find((candidate) => candidate.id === captainId);
  const content = (name: Parameters<typeof captainDocument>[2]) =>
    captainDocument(live, captainId, name)?.content.trim() ?? "";
  const notes = content("NOTES.md");
  const instructions = [captain?.instructions.trim(), content("AGENTS.md")]
    .filter(Boolean)
    .join("\n\n");
  const digest = content("DIGEST.md");
  const digestNew =
    captainDigestNewSection(digest) ?? captainDigestMarkdownExcerpt(digest).markdown;
  const markdown = (text: string) =>
    text === "" ? null : <SelectableMarkdownText markdown={text} textStyle={markdownStyle} />;
  return (
    <DuetProfileLibrary
      name={props.name}
      captain={props.captain}
      document={props.document}
      environmentId={props.environmentId}
      instructions={markdown(instructions)}
      digest={markdown(digestNew)}
      crew={markdown(content("CREW.md"))}
      notes={markdown(notes)}
      memories={(live?.memories ?? []).filter(
        (memory) => memory.captainId === captainId && memory.essential,
      )}
    />
  );
}
