import {
  laterCaptainNeedsYou,
  nextCaptainAttentionCursor,
  type CaptainAssignmentIndex,
  type CaptainInboxItem,
} from "@t3tools/client-runtime/state/captains";
import type { Captain, CaptainAssignmentsPage, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { RegistryContext } from "@effect/atom-react";
import { decisionState } from "./soloDecision";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { duetNeedsYouQueue, type DuetNeedsYouEntry } from "./duetNavigation";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { linkedDecision } from "../threads/linkedThreadRoute";
import { useOpenThreadFromSheet } from "./captainSheetSupport";
import { useAssignmentThreadTargets } from "./useAssignmentThreadTargets";

const ENTRY_SYMBOL = {
  approval: "exclamationmark.shield",
  input: "questionmark.bubble",
  review: "checkmark.circle",
} as const;

/** The Duets overview's Needs you list: what waits on the user, each opening its exact request or result. */
export function DuetNeedsYouSection(props: {
  readonly settled?: boolean;
  readonly entries: ReadonlyArray<DuetNeedsYouEntry>;
  /** The total is a lower bound: a server left some open work unloaded. */
  readonly partial?: boolean;
  readonly duetName: (entry: DuetNeedsYouEntry) => Captain["name"] | undefined;
}) {
  const gt = useGT();
  return (
    <View>
      {props.entries.length === 0 ? (
        props.settled === false || props.partial ? null : (
          <Text className="text-sm text-foreground-muted">{gt`Nothing is waiting on you.`}</Text>
        )
      ) : (
        props.entries.map((entry) => (
          <DuetNeedsYouRow key={entry.key} entry={entry} duet={props.duetName(entry)} />
        ))
      )}
    </View>
  );
}

/**
 * Opens one waiting item. A request opens its thread with that request first; a worker this app
 * can't reach opens read through the Duet host's link, like a Tasks row. A result opens its details.
 */
export function useOpenDuetNeedsYouEntry(
  entry: DuetNeedsYouEntry | undefined,
  viaEnvironmentId: DuetNeedsYouEntry["environmentId"],
  full: boolean,
  fromConversation = false,
) {
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const selectDetail = useSelectWorkspaceDetail();
  const openFromSheet = useOpenThreadFromSheet();
  const openLinkedRead = useOpenLinkedThreadRead();
  const openDuetSolo = useOpenDuetSolo();
  const remote =
    entry !== undefined &&
    entry.kind !== "review" &&
    entry.threadRef.environmentId !== entry.environmentId
      ? entry.threadRef
      : null;
  const target = useAssignmentThreadTargets(entry?.environmentId ?? viaEnvironmentId, [remote]);
  if (entry === undefined) return undefined;
  return () => {
    if (entry.kind === "review") {
      navigation.navigate("CaptainTasks", {
        environmentId: String(entry.environmentId),
        captainId: String(entry.captainId),
        assignmentCardKey: entry.cardKey,
      });
      return;
    }
    const opened = entry.decisionTarget;
    if (
      !fromConversation &&
      entry.sourceThreadId &&
      opened &&
      opened.environmentId === entry.threadRef.environmentId &&
      opened.threadId === entry.threadRef.threadId &&
      opened.requestId === entry.requestId
    ) {
      const atom = decisionState(entry.environmentId, opened, opened.requestId);
      const state = registry.get(atom);
      if (!state.opened) registry.set(atom, { ...state, opened });
      if (full) openFromSheet(entry.environmentId, entry.sourceThreadId, null);
      else
        selectDetail({
          name: "Thread",
          params: { environmentId: entry.environmentId, threadId: entry.sourceThreadId },
        });
      return;
    }
    const destination = remote === null ? null : target(remote);
    const linked =
      destination?.linked ??
      (destination === null && remote !== null
        ? { viaEnvironmentId: entry.environmentId, label: remote.environmentId }
        : undefined);
    if (
      fromConversation &&
      openDuetSolo(
        linked === undefined ? entry.threadRef : { ...entry.threadRef, linked },
        entry.title,
        entry.requestId,
        entry.decisionTarget,
      )
    ) {
      return;
    }
    if (linked !== undefined) {
      openLinkedRead(entry.threadRef, linked, entry.title, {
        replace: full,
        ...linkedDecision(entry.requestId, entry.decisionTarget),
      });
      return;
    }
    if (full) {
      openFromSheet(entry.threadRef.environmentId, entry.threadRef.threadId, entry.requestId);
      return;
    }
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(entry.threadRef.environmentId),
        threadId: String(entry.threadRef.threadId),
        ...(entry.requestId === null ? {} : { request: entry.requestId }),
      },
    });
  };
}

/** One waiting item in the Duets overview, styled like its other cards. */
export function DuetNeedsYouRow(props: {
  readonly entry: DuetNeedsYouEntry;
  readonly duet: Captain["name"] | undefined;
}) {
  const { entry } = props;
  const gt = useGT();
  const open = useOpenDuetNeedsYouEntry(entry, entry.environmentId, true)!;
  const request = entry.kind !== "review";
  const kindLabel =
    entry.kind === "approval"
      ? gt({ context: "a request waiting for the user's approval" })`Approval`
      : entry.kind === "input"
        ? gt({ context: "a question waiting for the user's answer" })`Question`
        : gt`Result to review`;
  const detail = props.duet === undefined ? kindLabel : `${kindLabel} · ${props.duet}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}, ${detail}`}
      onPress={open}
      className={cn(
        "my-1 min-h-[68px] flex-row items-center gap-3 rounded-2xl border px-3.5 py-2.5",
        request
          ? "border-warning-border bg-warning/10 active:bg-warning/20"
          : "border-border-subtle bg-grouped-card active:bg-subtle",
      )}
    >
      <SymbolView
        name={ENTRY_SYMBOL[entry.kind]}
        size={18}
        tintColorClassName={request ? "accent-warning-foreground" : "accent-icon-muted"}
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={cn(
            "font-t3-medium text-xs",
            request ? "text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {kindLabel}
        </Text>
        <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
          {entry.title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {props.duet === undefined ? null : `${props.duet} · `}
          <RelativeTime timestamp={entry.updatedAt} />
        </Text>
      </View>
      <SymbolView name="chevron.right" size={13} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

/** Waiting items a server left unloaded, paged in on request. */
export function LaterNeedsYou(props: {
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
    <View>
      {entries.map((entry) => (
        <DuetNeedsYouRow key={entry.key} entry={entry} duet={props.duetName(entry)} />
      ))}
      {next !== null || query.isPending || query.error !== null ? (
        <View className="flex-row pt-1">
          <Button
            size="compact"
            tone="text"
            loading={query.isPending}
            disabled={query.isPending}
            label={query.error === null ? gt`Show older results` : gt`Try again`}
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
