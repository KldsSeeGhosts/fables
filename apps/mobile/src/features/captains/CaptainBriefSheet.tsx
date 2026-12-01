import { useAtomValue } from "@effect/atom-react";
import { captainDocument } from "@t3tools/client-runtime/state/captains";
import {
  captainDigestMarkdownExcerpt,
  captainDigestNewSection,
} from "@t3tools/client-runtime/state/captain-digest";
import {
  AuthOrchestrationReadScope,
  CaptainId,
  EnvironmentId,
  ThreadId,
  type CaptainDocumentName,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useSheetStackOptions } from "../layout/nested-stacks";
import { openSettings } from "../settings/settings-navigation";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { DuetBriefAutomations } from "./DuetBriefAutomations";
import {
  DuetBriefBody,
  DuetNewConversationButton,
  DuetProfileLineage,
  DuetProfileComputer,
  DuetProfileEditor,
  DuetProfileLibrary,
} from "./DuetBriefBody";
import { duetProfileWorkspaceMenuAtom, DuetProfileRoundButton } from "./DuetProfileChrome";
import { useCaptainEnvironments } from "./useCaptainsDirectory";
import { useDuetTokens } from "./useDuetTokens";

// This stack installs its own iOS pop-gesture delegate so the profile can draw its headers.
const ProfileStack = createNativeStackNavigator<{ Profile: undefined; Lineage: undefined }>();

export type CaptainProfilePage = "scheduled" | "library" | "computer" | "edit";

export type CaptainBriefParams = {
  readonly environmentId: string;
  readonly captainId: string;
  readonly conversationThreadId?: string;
  readonly page?: CaptainProfilePage;
  readonly document?: CaptainDocumentName;
  /** Opens on Lineage, where finished Solos are listed. */
  readonly lineage?: boolean;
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
  const push = (next: CaptainProfilePage) =>
    navigation.dispatch(StackActions.push("CaptainBrief", { ...route.params, page: next }));
  const title =
    page === "scheduled"
      ? gt("Scheduled tasks")
      : page === "library"
        ? gt("Library", { $context: "Duet profile tab" })
        : page === "computer"
          ? gt("Computer", { $context: "Duet profile tab" })
          : page === "edit"
            ? gt("Edit profile")
            : gt("Profile", { $context: "noun, a Duet's profile" });
  const unavailable = readDenied
    ? gt("You cannot read Duets in this environment.")
    : !hostAvailable
      ? gt("This host is unavailable.")
      : live.error !== null && live.data === null
        ? live.error
        : live.data !== null && captain === undefined
          ? gt("This Duet no longer exists.")
          : null;
  if (page === undefined && captain !== undefined) {
    const closeSheet = () => navigation.goBack();
    return (
      <ProfileStack.Navigator
        initialRouteName={route.params.lineage ? "Lineage" : "Profile"}
        screenOptions={{ ...stackOptions, headerShown: false }}
      >
        <ProfileStack.Screen name="Profile">
          {({ navigation: profileNavigation }) => (
            <View className="flex-1" style={{ backgroundColor: tokens.background }}>
              <View className="min-h-[54px] flex-row items-center justify-between px-3 pt-1">
                <DuetProfileRoundButton icon="xmark" label={gt("Close")} onPress={closeSheet} />
                <DuetProfileRoundButton
                  icon="bell.badge"
                  label={gt("Notifications")}
                  onPress={() => openSettings(navigation, "SettingsNotifications")}
                />
              </View>
              <ScreenScrollView
                className="flex-1"
                contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 8 }}
              >
                <DuetBriefBody
                  environmentId={environmentId}
                  captain={captain}
                  machine={host?.label}
                  hostAvailable={hostAvailable}
                  editable={editable}
                  documentCount={
                    live.data?.documents.filter(
                      (document) =>
                        document.captainId === captainId && document.content.trim() !== "",
                    ).length ?? null
                  }
                  onOpenPage={push}
                  onOpenLineage={() => profileNavigation.navigate("Lineage")}
                />
              </ScreenScrollView>
              <View style={{ paddingBottom: Math.max(insets.bottom, 10) }}>
                <DuetNewConversationButton
                  environmentId={environmentId}
                  captain={captain}
                  hostAvailable={hostAvailable}
                />
              </View>
            </View>
          )}
        </ProfileStack.Screen>
        <ProfileStack.Screen name="Lineage">
          {({ navigation: profileNavigation }) => (
            <View className="flex-1" style={{ backgroundColor: tokens.background }}>
              <View className="min-h-[54px] flex-row items-center gap-3 px-3 pt-1">
                <DuetProfileRoundButton
                  icon="chevron.left"
                  label={gt("Back")}
                  onPress={() => {
                    // canGoBack() also counts the parent stack, which would close the sheet.
                    if (profileNavigation.getState().index > 0) profileNavigation.goBack();
                    else if (route.params.lineage && route.params.conversationThreadId) {
                      navigation.dispatch(
                        StackActions.replace("ThreadAgents", {
                          environmentId,
                          threadId: ThreadId.make(route.params.conversationThreadId),
                        }),
                      );
                    } else profileNavigation.dispatch(StackActions.replace("Profile"));
                  }}
                />
                <Text
                  accessibilityRole="header"
                  className="flex-1 text-center font-t3-semibold text-base"
                >
                  {gt("Lineage")}
                </Text>
                <View className="w-[44px]" />
              </View>
              <ScreenScrollView
                className="flex-1"
                contentContainerStyle={{
                  paddingHorizontal: 14,
                  paddingBottom: Math.max(insets.bottom, 20),
                }}
              >
                <DuetProfileLineage
                  captain={captain}
                  environmentId={environmentId}
                  hostAvailable={hostAvailable}
                  machine={host?.label}
                  closeSheet={closeSheet}
                />
              </ScreenScrollView>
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
          label={page === undefined ? gt("Close") : gt("Back")}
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
      <ScreenScrollView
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
            {unavailable ?? gt("Loading the brief…")}
          </Text>
        ) : page === "scheduled" ? (
          <DuetBriefAutomations
            environmentId={environmentId}
            captain={captain}
            hostAvailable={hostAvailable}
          />
        ) : page === "library" ? (
          <ProfileLibraryDocuments
            environmentId={environmentId}
            captainId={captainId}
            live={live.data}
            name={captain.name}
            captain={captain}
            document={document}
          />
        ) : page === "computer" ? (
          <DuetProfileComputer
            environmentId={environmentId}
            captain={captain}
            machine={host?.label}
            hostAvailable={hostAvailable}
            menu={menu}
          />
        ) : page === "edit" ? (
          <DuetProfileEditor environmentId={environmentId} captain={captain} editable={editable} />
        ) : null}
      </ScreenScrollView>
    </View>
  );
}

function ProfileLibraryDocuments(props: {
  readonly environmentId: EnvironmentId;
  readonly captainId: CaptainId;
  readonly live: Parameters<typeof captainDocument>[0];
  readonly name: string;
  readonly captain: Parameters<typeof DuetProfileLibrary>[0]["captain"];
  readonly document: CaptainDocumentName | undefined;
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
