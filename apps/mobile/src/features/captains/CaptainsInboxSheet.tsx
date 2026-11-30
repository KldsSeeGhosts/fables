import {
  captainInboxItems,
  captainResultsAwaitingReview,
  laterCaptainNeedsYou,
  nextCaptainAttentionCursor,
  withCaptainAssignmentInboxItems,
  type CaptainAssignmentIndex,
  type CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import type { Captain, CaptainAssignmentsPage, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { CAPTAIN_INBOX_KIND_LABELS } from "./captainLabels";
import { duetInboxGroups } from "./captainInbox";
import { CaptainOrb } from "./CaptainOrb";
import { DuetCreature } from "./DuetCreature";
import { useDuetShell } from "./useDuetShell";
import { useDuetTokens } from "./useDuetTokens";
import { CaptainEnvironmentNotices, useOpenThreadFromSheet } from "./captainSheetSupport";
import { Button } from "../../components/ui/Button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { DuetNeedsYouRow, DuetNeedsYouSection } from "./DuetNeedsYouSection";
import { duetNeedsYouQueue, type DuetNeedsYouEntry } from "./duetNavigation";
import { useDuetNavigation } from "./useDuetNavigation";
import { useCaptainAssignments, useCaptainsDirectory } from "./useCaptainsDirectory";

const KIND_ICON = {
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  "subagent-request": "arrow.triangle.branch",
} as const satisfies Record<CaptainInboxItem["kind"], string>;

/** Approvals and questions waiting on you from every Captain and its crew; each opens its thread. */
export function CaptainsInboxSheet() {
  const duetNavigation = useDuetNavigation();
  return duetNavigation ? <NeedsYouSheet /> : <LegacyCaptainsInboxSheet />;
}

function NeedsYouSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const { environments, shells } = useCaptainsDirectory();
  const assignments = useCaptainAssignments();
  const requests = withCaptainAssignmentInboxItems(
    captainInboxItems(environments, shells),
    assignments,
  );
  const queue = duetNeedsYouQueue(requests, captainResultsAwaitingReview(assignments), Infinity);
  const partial = assignments?.partial ?? new Map();
  const duetName = (entry: DuetNeedsYouEntry) =>
    environments
      .find(({ environmentId }) => environmentId === entry.environmentId)
      ?.captains.find(({ id }) => id === entry.captainId)?.name;
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt("Needs you", { $context: "Home section of requests and results waiting" })}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <CaptainEnvironmentNotices environments={environments} />
          <DuetNeedsYouSection
            full
            settled={environments.every(({ status }) => status === "ready")}
            entries={queue.entries}
            total={queue.total}
            partial={partial.size > 0}
            duetName={duetName}
          />
          {[...partial].map(([environmentId, cursor]) => (
            <LaterNeedsYou
              key={environmentId}
              environmentId={environmentId}
              cursor={cursor}
              live={assignments}
              liveRequests={requests}
              duetName={duetName}
            />
          ))}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function LaterNeedsYou(props: {
  readonly environmentId: EnvironmentId;
  readonly cursor: NonNullable<CaptainAssignmentsPage["nextCursor"]>;
  readonly live: CaptainAssignmentIndex | null;
  readonly liveRequests: ReadonlyArray<CaptainInboxItem>;
  readonly duetName: (entry: DuetNeedsYouEntry) => Captain["name"] | undefined;
}) {
  const gt = useGT();
  const [cursor, setCursor] = useState<typeof props.cursor | null>(null);
  const [loaded, setLoaded] = useState<ReadonlyArray<CaptainAssignmentsPage>>([]);
  const query = useEnvironmentQuery(
    cursor === null
      ? null
      : serverEnvironment.captainAssignmentsPage({
          environmentId: props.environmentId,
          input: { cursor },
        }),
  );
  const current = cursor === null ? null : query.data;
  const pages = current === null ? loaded : [...loaded, current];
  const { requests, reviews } = laterCaptainNeedsYou(
    props.environmentId,
    pages,
    props.live,
    props.liveRequests,
  );
  const entries = duetNeedsYouQueue(requests, reviews, Infinity).entries;
  const next = nextCaptainAttentionCursor(
    cursor,
    cursor === null ? props.cursor : (current?.nextCursor ?? null),
  );
  return (
    <View className="pb-1">
      {entries.map((entry) => (
        <DuetNeedsYouRow key={entry.key} entry={entry} full duet={props.duetName(entry)} />
      ))}
      {next !== null || query.isPending || query.error !== null ? (
        <View className="flex-row px-4 pt-1">
          <Button
            size="compact"
            tone="text"
            loading={query.isPending}
            disabled={query.isPending}
            label={query.error === null ? gt("Show older results") : gt("Try again")}
            onPress={() => {
              if (query.error !== null) {
                query.refresh();
                return;
              }
              if (next === null) return;
              setLoaded(pages);
              setCursor(next);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

function LegacyCaptainsInboxSheet() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const isDuet = useDuetShell();
  const tokens = useDuetTokens();
  const { environments, shells } = useCaptainsDirectory();
  const allItems = captainInboxItems(environments, shells);
  const duetGroups = isDuet ? duetInboxGroups(allItems) : [];
  const items = isDuet ? duetGroups.flatMap((group) => group.items) : allItems;
  const captainOf = (item: CaptainInboxItem) =>
    environments
      .find(({ environmentId }) => environmentId === item.environmentId)
      ?.captains.find((captain) => captain.id === item.captainId);
  const openThread = useOpenThreadFromSheet();
  const open = (item: CaptainInboxItem) =>
    openThread(item.threadRef.environmentId, item.threadRef.threadId);
  // Nothing waits only once every environment has answered.
  const settled = environments.every(({ status }) => status === "ready");
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt("Inbox")}
        subtitle={
          isDuet && items.length > 0
            ? gt("{count, plural, =1 {1 waits on you} other {{count} wait on you}}", {
                count: items.length,
              })
            : undefined
        }
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-2 pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <CaptainEnvironmentNotices environments={environments} />
          {items.length === 0 ? (
            settled ? (
              <Text className="px-5 py-8 text-center text-sm text-foreground-muted">
                {gt("Nothing waits on you.")}
              </Text>
            ) : null
          ) : isDuet ? (
            duetGroups.map((group) => {
              const captain = captainOf(group.items[0]!);
              return (
                <View key={group.key} className="-mx-2 pb-2">
                  {captain ? (
                    <View className="flex-row items-center gap-[7px] px-4 pb-1 pt-3.5">
                      <DuetCreature captain={captain} size={18} state="waiting" />
                      <Text
                        className="font-t3-medium"
                        style={{ fontSize: 13, color: tokens.muted }}
                      >
                        {captain.name}
                      </Text>
                    </View>
                  ) : null}
                  {group.items.map((item, index) => {
                    const kind = m(CAPTAIN_INBOX_KIND_LABELS[item.kind]);
                    const from = captain
                      ? item.isChild
                        ? gt("Solo for {name}", { name: captain.name })
                        : captain.name
                      : null;
                    return (
                      <Pressable
                        key={`${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}`}
                        accessibilityRole="button"
                        accessibilityLabel={[kind, item.title, from].filter(Boolean).join(", ")}
                        accessibilityHint={gt("Opens the thread to answer it")}
                        onPress={() => open(item)}
                        className="min-h-16 flex-row items-start gap-3 py-[11px] pl-4 pr-2.5"
                        style={({ pressed }) => ({
                          backgroundColor: pressed ? tokens.row : undefined,
                        })}
                      >
                        {index === 0 ? null : (
                          <View
                            className="absolute right-0 top-0 h-px"
                            style={{ left: 56, backgroundColor: tokens.hairline }}
                          />
                        )}
                        <View
                          className="h-7 w-7 items-center justify-center rounded-lg"
                          style={{ backgroundColor: tokens.bubble }}
                        >
                          <SymbolView
                            name={KIND_ICON[item.kind]}
                            size={15}
                            tintColor={tokens.needsInput}
                          />
                        </View>
                        <View className="min-w-0 flex-1">
                          <Text
                            className="font-t3-medium"
                            style={{ fontSize: 12, lineHeight: 16, color: tokens.needsInputText }}
                          >
                            {kind}
                          </Text>
                          <Text
                            className="font-t3-medium"
                            style={{ fontSize: 15, lineHeight: 20, color: tokens.foreground }}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                          <Text
                            style={{ fontSize: 13, lineHeight: 18, color: tokens.meta }}
                            numberOfLines={1}
                          >
                            {from ? `${from} · ` : null}
                            <RelativeTime timestamp={item.updatedAt} />
                          </Text>
                        </View>
                        <View className="self-center">
                          <SymbolView name="chevron.right" size={14} tintColor={tokens.icon} />
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              );
            })
          ) : (
            items.map((item) => {
              const captain = captainOf(item);
              const kind = m(CAPTAIN_INBOX_KIND_LABELS[item.kind]);
              const from = captain
                ? item.isChild
                  ? gt("Solo for {name}", { name: captain.name })
                  : captain.name
                : null;
              return (
                <Pressable
                  key={`${item.kind}:${item.threadRef.environmentId}:${item.threadRef.threadId}`}
                  accessibilityRole="button"
                  accessibilityLabel={[kind, item.title, from].filter(Boolean).join(", ")}
                  accessibilityHint={gt("Opens the thread to answer it")}
                  onPress={() => open(item)}
                  className="mb-2 gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3 active:bg-subtle"
                >
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name={KIND_ICON[item.kind]}
                      size={14}
                      tintColorClassName="accent-warning-foreground"
                    />
                    <Text className="min-w-0 flex-1 font-t3-medium text-xs text-warning-foreground">
                      {kind}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      <RelativeTime timestamp={item.updatedAt} />
                    </Text>
                  </View>
                  <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
                    {item.title}
                  </Text>
                  {captain && from ? (
                    <View className="flex-row items-center gap-2">
                      <CaptainOrb captain={captain} size={18} />
                      <Text className="text-xs text-foreground-muted">{from}</Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
