import { captainDocument } from "@t3tools/client-runtime/state/captains";
import {
  captainDigestMarkdownExcerpt,
  captainDigestNewSection,
} from "@t3tools/client-runtime/state/captain-digest";
import { AuthOrchestrationReadScope, CaptainId, EnvironmentId } from "@t3tools/contracts";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { CaptainOrb } from "./CaptainOrb";
import { DuetBriefAutomations } from "./DuetBriefAutomations";
import { DuetBriefBody } from "./DuetBriefBody";
import { useDuetShell } from "./useDuetShell";

export type CaptainBriefParams = {
  readonly environmentId: string;
  readonly captainId: string;
};

function BriefSection(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-4">
      <Text className="font-t3-medium text-xs text-foreground-muted">{props.title}</Text>
      {props.children}
    </View>
  );
}

export function CaptainBriefSheet({ route }: StaticScreenProps<CaptainBriefParams>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const isDuet = useDuetShell();
  const markdownStyle = useMarkdownPreviewStyles().nativeTextStyle;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const captainId = CaptainId.make(route.params.captainId);
  const hostAvailable =
    useEnvironments().environments.find(
      (environment) => environment.environmentId === environmentId,
    )?.connection.phase === "connected";
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const readDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const live = useEnvironmentQuery(
    canRead ? serverEnvironment.captainsLive({ environmentId, input: { captainId } }) : null,
  );
  const captain = live.data?.captains.find((candidate) => candidate.id === captainId);
  const notes = captainDocument(live.data, captainId, "NOTES.md")?.content.trim() ?? "";
  const profileInstructions = captain?.instructions.trim() ?? "";
  const agentInstructions =
    captainDocument(live.data, captainId, "AGENTS.md")?.content.trim() ?? "";
  const instructions = [profileInstructions, agentInstructions].filter(Boolean).join("\n\n");
  const digest = captainDocument(live.data, captainId, "DIGEST.md")?.content ?? "";
  // Only a digest with no `## New` section falls back to its excerpt; an empty one is empty.
  const digestNew =
    captainDigestNewSection(digest) ?? captainDigestMarkdownExcerpt(digest).markdown;
  const unavailable = readDenied
    ? gt("You cannot read Duets in this environment.")
    : !hostAvailable
      ? gt("This host is unavailable.")
      : live.error !== null && live.data === null
        ? live.error
        : live.data !== null && captain === undefined
          ? gt("This Duet no longer exists.")
          : null;
  const memories = (live.data?.memories ?? []).filter(
    (memory) => memory.captainId === captainId && memory.essential,
  );
  const markdown = (text: string) => (
    <SelectableMarkdownText markdown={text} textStyle={markdownStyle} />
  );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={
          isDuet
            ? gt("Profile", { $context: "noun, a Duet's profile" })
            : (captain?.name ?? gt("Brief", { $context: "noun, what a Duet knows" }))
        }
        subtitle={
          captain && !isDuet ? gt("Brief", { $context: "noun, what a Duet knows" }) : undefined
        }
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {captain !== undefined && !hostAvailable ? (
            <Text className="px-4 pb-2 text-sm text-foreground-muted">
              {gt("This host is unavailable. The profile shows the last known information.")}
            </Text>
          ) : null}
          {captain === undefined ? (
            <Text className="px-5 py-8 text-center text-sm text-foreground-muted">
              {unavailable ?? gt("Loading the brief…")}
            </Text>
          ) : isDuet ? (
            <DuetBriefBody
              environmentId={environmentId}
              captain={captain}
              hostAvailable={hostAvailable}
              instructions={instructions === "" ? null : markdown(instructions)}
              digest={digestNew === "" ? null : markdown(digestNew)}
              notes={notes === "" ? null : markdown(notes)}
              memories={memories}
            />
          ) : (
            <>
              <View className="flex-row items-center gap-3 px-4 pb-4 pt-2">
                <CaptainOrb captain={captain} size={44} />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-lg text-foreground" numberOfLines={1}>
                    {captain.name}
                  </Text>
                  {captain.role.trim() ? (
                    <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                      {captain.role}
                    </Text>
                  ) : null}
                </View>
              </View>
              <BriefSection title={gt("Instructions", { $context: "Duet document" })}>
                {instructions === "" ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt("No instructions yet.")}
                  </Text>
                ) : (
                  markdown(instructions)
                )}
              </BriefSection>
              <BriefSection title={gt("New in the digest")}>
                {digestNew === "" ? (
                  <Text className="text-sm text-foreground-muted">{gt("Nothing new yet.")}</Text>
                ) : (
                  markdown(digestNew)
                )}
              </BriefSection>
              <BriefSection title={gt("Notes")}>
                {notes === "" ? (
                  <Text className="text-sm text-foreground-muted">{gt("No notes yet.")}</Text>
                ) : (
                  markdown(notes)
                )}
              </BriefSection>
              <BriefSection title={gt("Always remembers")}>
                {memories.length === 0 ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt("No essential memories yet.")}
                  </Text>
                ) : (
                  memories.map((memory) => (
                    <Text key={memory.id} className="text-sm text-foreground">
                      {`• ${memory.text}`}
                    </Text>
                  ))
                )}
              </BriefSection>
              <BriefSection title={gt("Scheduled tasks")}>
                <DuetBriefAutomations
                  environmentId={environmentId}
                  captain={captain}
                  hostAvailable={hostAvailable}
                />
              </BriefSection>
            </>
          )}
          {captain?.kind === "chorus" && captain.archivedAt === null ? (
            <BriefSection title={gt("Linked machines")}>
              <Text className="text-xs text-foreground-muted">
                <T>
                  Chorus recaps can be incomplete when a linked machine is offline or running an
                  older version.
                </T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>
                  Routing to a Duet on another machine requires a full-access link. A confirmed
                  route can show an unknown status while that machine is offline. Routed results
                  appear the next time you message Chorus.
                </T>
              </Text>
            </BriefSection>
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
