import { useLeaveDuetDetails } from "./duet-details-navigation";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import {
  captainScratchStatusLabel,
  type CaptainScratchLineageRow,
} from "@t3tools/client-runtime/state/captain-scratch-lineage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { relativeTime } from "../../lib/time";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useOpenDuetSolo } from "../threads/useOpenDuetSolo";
import { useOpenThreadFromSheet } from "./captainSheetSupport";
import { useDuetTokens } from "./useDuetTokens";

/**
 * Scratch work the conversation launched on linked environments, opened where it runs. The sheet
 * reads the rows with `useCaptainScratchLineage` so its empty text can account for them.
 */
export function CaptainScratchLineageSection(props: {
  readonly environmentId: EnvironmentId;
  readonly conversationThreadId: ThreadId;
  readonly rows: ReadonlyArray<CaptainScratchLineageRow>;
  readonly isDuet: boolean;
  readonly closeSheet?: (() => void) | undefined;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { rows } = props;
  const { presentationById } = useEnvironments();
  const linked = useLinkedEnvironments(
    rows.length > 0 ? props.environmentId : null,
    rows.map((row) => row.entry.destination.environmentId),
  );
  const openThread = useOpenThreadFromSheet(props.closeSheet);
  const openLinkedRead = useOpenLinkedThreadRead();
  const openDuetSolo = useOpenDuetSolo();
  const leaveInspector = useLeaveDuetDetails();
  if (rows.length === 0) return null;
  const open = (row: CaptainScratchLineageRow) => {
    const { destination, state } = row.entry;
    const own = presentationById.get(destination.environmentId);
    const label = linked.get(destination.environmentId);
    const throughLink =
      label !== undefined &&
      resolveLinkedThreadOpen({
        environmentId: destination.environmentId,
        viaEnvironmentId: props.environmentId,
        own: own && { connected: own.connection.phase === "connected" },
        linked: true,
      }) === "linked";
    const target = { environmentId: destination.environmentId, threadId: destination.threadId };
    if (throughLink) {
      const linked = { viaEnvironmentId: props.environmentId, label };
      if (openDuetSolo({ ...target, linked }, state.title)) return;
      const open = () =>
        openLinkedRead(target, linked, state.title, {
          replace: leaveInspector === null,
          source: {
            environmentId: String(props.environmentId),
            threadId: String(props.conversationThreadId),
          },
        });
      if (leaveInspector) leaveInspector(open);
      else open();
      return;
    }
    if (!openDuetSolo(target, state.title))
      openThread(destination.environmentId, destination.threadId);
  };
  return (
    <View className={props.isDuet ? "-mx-2 pb-3" : "pb-3"}>
      <Text
        className={
          props.isDuet
            ? "px-4 pb-1 pt-3.5 font-t3-medium"
            : "px-3 pb-1 pt-2 font-t3-medium text-xs text-foreground-muted"
        }
        style={props.isDuet ? { fontSize: 13, color: tokens.muted } : undefined}
      >
        {gt`Linked Scratch`}
      </Text>
      {rows.map((row) => (
        <ScratchRow
          key={row.key}
          row={row}
          isDuet={props.isDuet}
          onOpen={row.status === "deleted" ? null : () => open(row)}
        />
      ))}
    </View>
  );
}

function ScratchRow(props: {
  readonly row: CaptainScratchLineageRow;
  readonly isDuet: boolean;
  readonly onOpen: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const tokens = useDuetTokens();
  const nowMs = useNowMinuteMs();
  const { entry, status, live } = props.row;
  const statusLabel = captainScratchStatusLabel(status, m);
  const confirmed = live
    ? null
    : gt`Last confirmed ${{ time: relativeTime(entry.lastConfirmedAt, nowMs, m) }} ago`;
  const detail = [entry.destination.label, statusLabel, confirmed]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.state.title}, ${detail}`}
      accessibilityState={{ disabled: props.onOpen === null }}
      disabled={props.onOpen === null}
      onPress={props.onOpen ?? undefined}
      className={
        props.isDuet
          ? "min-h-16 flex-row items-center gap-3 py-[11px] pl-4 pr-2.5"
          : "flex-row items-center gap-3 rounded-xl px-3 py-2.5 active:bg-subtle"
      }
      style={
        props.isDuet
          ? ({ pressed }) => ({ backgroundColor: pressed ? tokens.row : undefined })
          : undefined
      }
    >
      {props.isDuet ? (
        <SymbolView name="bubble.left" size={16} tintColor={tokens.icon} />
      ) : (
        <SymbolView name="bubble.left" size={16} tintColorClassName="accent-icon-muted" />
      )}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={
            props.isDuet
              ? "min-w-0 font-t3-medium"
              : "min-w-0 font-t3-medium text-sm text-foreground"
          }
          style={
            props.isDuet ? { fontSize: 15, lineHeight: 20, color: tokens.foreground } : undefined
          }
          numberOfLines={1}
        >
          {entry.state.title}
        </Text>
        <Text
          className={props.isDuet ? undefined : "text-xs text-foreground-muted"}
          style={props.isDuet ? { fontSize: 13, lineHeight: 18, color: tokens.meta } : undefined}
          numberOfLines={1}
        >
          {detail}
        </Text>
      </View>
      {props.onOpen === null ? null : props.isDuet ? (
        <SymbolView name="chevron.right" size={14} tintColor={tokens.icon} />
      ) : (
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
      )}
    </Pressable>
  );
}
