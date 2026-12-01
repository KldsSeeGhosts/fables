import {
  captainLocalTaskStatus,
  captainSubagentTaskStatus,
  type CaptainTaskStatus,
} from "@t3tools/client-runtime/state/captain-tasks";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { formatModelSlugName } from "@t3tools/shared/model";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  resolveSubagentMetadata,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import { formatSubagentEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, OrchestrationV2Subagent } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProviderIcon, ProviderInstanceIcon } from "../../components/ProviderIcon";
import { cn } from "../../lib/cn";
import {
  useEnvironmentServerConfig,
  useProject,
  useQuietThreadShell,
  useThreadShell,
} from "../../state/entities";
import { SUBAGENT_TONE_TEXT_CLASS, SubagentStatusDot } from "./SubagentStatusDot";
import { useDuetTokens } from "../captains/useDuetTokens";
import { resolveSubagentRowPresentation } from "./threadAgentsPresentation";

type SubagentRowSubagent = Pick<
  OrchestrationV2Subagent,
  | "threadId"
  | "childThreadId"
  | "model"
  | "modelSelection"
  | "driver"
  | "providerInstanceId"
  | "title"
  | "prompt"
  | "status"
  | "progress"
  | "result"
  | "remoteChild"
>;

export function SubagentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
  readonly elapsed: ReactNode;
  readonly duetLayout?: boolean;
  readonly offline?: boolean | undefined;
  readonly onOpen?: (() => void) | undefined;
  /** The task runs in a linked environment this app is connected to. */
  readonly canOpenRemote?: boolean;
}) {
  const messages = useMessages();
  const presentation = resolveSubagentRowPresentation(
    props.subagent,
    props.canOpenRemote,
    messages,
  );
  if (props.duetLayout) {
    return <DuetSoloRow {...props} title={presentation.title} />;
  }
  const detail = subagentCardDetail(presentation.detail);
  return (
    <View className="flex-row gap-3">
      <View className="h-5 justify-center">
        <SubagentStatusDot tone={presentation.tone} placement="sheet" />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <View className="min-h-5 flex-row items-center gap-2">
          <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
            <Text
              numberOfLines={1}
              className="min-w-0 shrink font-t3-medium text-sm text-foreground"
            >
              {presentation.title}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              className="shrink-0 text-xs text-foreground-muted"
            >
              ·
            </Text>
            <Text
              className={cn(
                "shrink-0 text-xs font-t3-medium",
                SUBAGENT_TONE_TEXT_CLASS[presentation.tone],
              )}
            >
              {presentation.statusLabel}
            </Text>
            {presentation.runsOn !== null ? (
              <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                <T>
                  on <Var>{presentation.runsOn}</Var>
                </T>
              </Text>
            ) : null}
          </View>
          {props.elapsed}
          {presentation.canOpenThread ? (
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-subtle" />
          ) : null}
        </View>
        <SubagentMetadata environmentId={props.environmentId} subagent={props.subagent} />
        {detail ? (
          <Text
            numberOfLines={3}
            className={cn(
              "text-xs text-foreground-muted",
              presentation.tone === "failed" && SUBAGENT_TONE_TEXT_CLASS.failed,
            )}
          >
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function DuetSoloStatus(props: {
  readonly status: CaptainTaskStatus | "offline";
  readonly variant?: "text";
  /** Replaces the status word, such as with the model when a section heading names the status. */
  readonly label?: string | undefined;
}) {
  const tokens = useDuetTokens();
  const { label, dot, text } = useDuetSoloStatus(props.status);
  return (
    <View className="shrink-0 flex-row items-center gap-1.5">
      {props.status === "offline" ? (
        <SymbolView
          accessibilityElementsHidden
          name="wifi.slash"
          size={12}
          tintColor={tokens.icon}
        />
      ) : (
        <View className="size-[6px] rounded-full" style={{ backgroundColor: dot }} />
      )}
      {props.variant === "text" ? (
        <Text
          className="shrink font-t3-medium"
          numberOfLines={1}
          style={{ fontSize: 12, color: text }}
        >
          {props.label ?? label}
        </Text>
      ) : (
        <Text style={{ fontSize: 12.5, color: text }}>{label}</Text>
      )}
    </View>
  );
}

function useDuetSoloStatus(status: CaptainTaskStatus | "offline") {
  const gt = useGT();
  const tokens = useDuetTokens();
  switch (status) {
    case "working":
      return {
        label: gt("Working", { $context: "Solo row status" }),
        dot: tokens.working,
        text: tokens.workingText,
      };
    case "needs-input":
      return {
        label: gt("Needs you", { $context: "Solo row status" }),
        dot: tokens.needsInput,
        text: tokens.needsInputText,
      };
    case "ready":
    case "done":
      return {
        label: gt("Done", { $context: "Solo row status" }),
        dot: tokens.ready,
        text: tokens.ready,
      };
    case "failed":
      return {
        label: gt("Failed", { $context: "Solo row status" }),
        dot: tokens.failed,
        text: tokens.failed,
      };
    case "offline":
      return {
        label: gt("Offline", { $context: "Solo row status" }),
        dot: tokens.icon,
        text: tokens.cardMuted,
      };
    case "stopped":
      return {
        label: gt("Stopped", { $context: "Solo row status" }),
        dot: tokens.icon,
        text: tokens.cardMuted,
      };
    case "scheduled":
    case "unknown":
      return {
        label: gt("Pending", { $context: "Solo row status" }),
        dot: tokens.icon,
        text: tokens.cardMuted,
      };
  }
}

function DuetSoloRow(props: {
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
  readonly offline?: boolean | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { environmentId, subagent } = props;
  const remote = subagent.remoteChild;
  const config = useEnvironmentServerConfig(remote?.environmentId ?? environmentId);
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === subagent.providerInstanceId,
  );
  const driver = provider?.driver ?? (remote === undefined ? subagent.driver : undefined);
  const model = provider?.models.find((candidate) => candidate.slug === subagent.model);
  const modelLabel = model
    ? (resolveModelShortName(model, driver) ?? model.name)
    : subagent.model
      ? formatModelSlugName(subagent.model)
      : null;
  const child = useQuietThreadShell(
    subagent.childThreadId === null ? null : scopeThreadRef(environmentId, subagent.childThreadId),
  );
  const status = props.offline
    ? "offline"
    : child
      ? captainLocalTaskStatus(child, subagent)
      : captainSubagentTaskStatus(subagent);
  const statusLabel = useDuetSoloStatus(status).label;
  const title =
    remote === undefined
      ? props.title
      : gt("{title} on {machine}", {
          title: props.title,
          machine: remote.label,
        });
  const content = (
    <>
      <View
        className="size-[28px] shrink-0 items-center justify-center rounded-lg border"
        style={{ backgroundColor: tokens.background, borderColor: tokens.hairline }}
      >
        {driver === undefined ? (
          <SymbolView name="robot" size={16} tintColor={tokens.icon} />
        ) : (
          <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={16} />
        )}
      </View>
      <Text className="min-w-0 flex-1 font-t3-medium" numberOfLines={1} style={{ fontSize: 15.5 }}>
        {title}
      </Text>
      {modelLabel !== null ? (
        <Text
          className="max-w-[82px] shrink"
          numberOfLines={1}
          style={{ fontSize: 12, color: tokens.cardMuted }}
        >
          {modelLabel}
        </Text>
      ) : null}
      <DuetSoloStatus status={status} />
      {props.onOpen ? <SymbolView name="chevron.right" size={15} tintColor={tokens.icon} /> : null}
    </>
  );
  const rowClass =
    "min-h-[48px] w-full flex-row items-center gap-[10px] rounded-[14px] pl-[8px] pr-[12px]";
  const style = {
    backgroundColor: tokens.card,
    ...(status === "needs-input" ? { borderWidth: 1, borderColor: tokens.needsInputRing } : {}),
  };
  return props.onOpen ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("{title}, {status}. Open Solo", { title, status: statusLabel })}
      onPress={props.onOpen}
      className={rowClass}
      style={({ pressed }) => ({
        ...style,
        backgroundColor: pressed ? tokens.cardHover : tokens.card,
      })}
    >
      {content}
    </Pressable>
  ) : (
    <View className={rowClass} style={style}>
      {content}
    </View>
  );
}

function SubagentMetadata(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
}) {
  const { environmentId, subagent } = props;
  const messages = useMessages();
  // A task in a linked environment runs a provider instance of that environment.
  const config = useEnvironmentServerConfig(subagent.remoteChild?.environmentId ?? environmentId);
  const providers = (config?.providers ?? []).map((candidate) => {
    const rawConfig = config?.settings.providerInstances[candidate.instanceId]?.config;
    const instanceConfig =
      rawConfig !== null && typeof rawConfig === "object"
        ? (rawConfig as Readonly<Record<string, unknown>>)
        : null;
    const agentId = instanceConfig?.source === "local" ? undefined : instanceConfig?.agentId;
    return {
      ...candidate,
      driverKind: candidate.driver,
      accentColor: normalizeProviderAccentColor(candidate.accentColor),
      acpRegistryAgentId: typeof agentId === "string" ? agentId.trim() || undefined : undefined,
    };
  });
  const provider = providers.find(
    (candidate) => candidate.instanceId === subagent.providerInstanceId,
  );
  const showBadge = provider !== undefined && shouldShowInstanceBadge(provider, providers);
  // A remote task's own driver is only a "remote" label.
  const driver =
    provider?.driver ?? (subagent.remoteChild === undefined ? subagent.driver : undefined);
  const parent = useThreadShell(scopeThreadRef(environmentId, subagent.threadId))?.source;
  const child = useThreadShell(
    subagent.childThreadId === null ? null : scopeThreadRef(environmentId, subagent.childThreadId),
  )?.source;
  const parentProject = useProject(
    parent ? scopeProjectRef(environmentId, parent.projectId) : null,
  );
  const childProject = useProject(child ? scopeProjectRef(environmentId, child.projectId) : null);
  const selection = subagent.modelSelection;
  const { modelLabel, modelSlug, workspace } = resolveSubagentMetadata(
    {
      model: subagent.model,
      modelSelection: selection,
      provider,
      parentThread: parent,
      childThread: child,
      parentProject,
      childProject,
    },
    messages,
  );
  const branchLabel = messages(msg("Branch", { $context: "field label" }));
  const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });
  return (
    <View className="min-w-0 flex-row items-center gap-1.5">
      {showBadge ? (
        <ProviderInstanceIcon
          provider={provider.driver}
          iconUrl={provider.iconUrl}
          size={12}
          displayName={resolveProviderInstanceDisplayName(provider)}
          accentColor={provider.accentColor}
          showBadge
        />
      ) : driver === undefined ? (
        <SymbolView name="robot" size={11} tintColorClassName="accent-icon-muted" />
      ) : (
        <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={12} />
      )}
      <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
        {provider ? `${resolveProviderInstanceDisplayName(provider)} · ` : ""}
        {modelLabel}
        {effort ? ` · ${effort}` : ""}
      </Text>
      {workspace.map(({ label, value }) => (
        // Preserve the label against flattening without making it a separate accessibility stop.
        <View
          key={label}
          collapsable={false}
          accessibilityLabel={`${label}: ${value}`}
          className="min-w-0 shrink flex-row items-center gap-1.5"
        >
          <Text className="text-xs text-foreground-muted">·</Text>
          <SymbolView
            name={label === branchLabel ? "arrow.triangle.branch" : "folder"}
            size={11}
            tintColorClassName="accent-icon-muted"
          />
          <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}
