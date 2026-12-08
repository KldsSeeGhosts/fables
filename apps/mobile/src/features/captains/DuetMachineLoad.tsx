import { type EnvironmentId } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { part, plural, useGT } from "gt-react-native";
import { Pressable, useWindowDimensions, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ProfileCard, Section } from "./DuetProfileRows";
import { machineLoadGauges, type MachineLoadGauge } from "./duetGauges";
import { useDuetTokens } from "./useDuetTokens";

/**
 * CPU, memory and disk on the machine the Duet runs on, colored by whether work there
 * stalls. The desktop details card reveals the exact figures on hover; a tap here says
 * them instead, and the figures ride along as the gauge's accessible value.
 */
export function DuetMachineLoad(props: {
  readonly environmentId: EnvironmentId;
  readonly hostAvailable: boolean;
}) {
  const gt = useGT();
  const { environmentId, hostAvailable } = props;
  const pressure = useServerConfigs().get(environmentId)?.hostPressure;
  const resources = useEnvironmentQuery(
    hostAvailable ? serverEnvironment.liveHostResources({ environmentId, input: {} }) : null,
  );
  const gauges = machineLoadGauges(resources.data, pressure);
  // Matches ListRowLayout: large text stacks the gauges so each label and figure keeps a full row.
  const stacked = useWindowDimensions().fontScale >= 1.5;
  if (gauges.length === 0) return null;
  return (
    <Section title={gt`Machine load`}>
      <ProfileCard>
        <View className={stacked ? undefined : "flex-row"}>
          {gauges.map((gauge, index) => (
            <MachineLoadGauge
              key={gauge.key}
              gauge={gauge}
              separated={index > 0}
              stacked={stacked}
            />
          ))}
        </View>
      </ProfileCard>
    </Section>
  );
}

function MachineLoadGauge(props: {
  readonly gauge: MachineLoadGauge;
  readonly separated: boolean;
  readonly stacked: boolean;
}) {
  const gt = useGT();
  const tokens = useDuetTokens();
  const { gauge } = props;
  const label =
    gauge.key === "cpu"
      ? gt({ context: "machine load row label" })`CPU`
      : gauge.key === "memory"
        ? gt({ context: "machine load row label" })`Memory`
        : gt({ context: "machine load row label" })`Disk`;
  const value =
    gauge.key === "cpu"
      ? gauge.fill === null
        ? gt`Unavailable`
        : `${gauge.fill}%`
      : gauge.key === "memory"
        ? `${formatBytes(gauge.usedMemoryBytes)} / ${formatBytes(gauge.totalMemoryBytes)}`
        : gt`${{ free: formatBytes(gauge.diskFreeBytes) }} free`;
  const description =
    gauge.key === "cpu"
      ? gauge.tone === "none"
        ? gt`${plural(
            { count: gauge.cpuCount },
            {
              one: part`${{ count: gauge.cpuCount }} CPU`,
              other: part`${{ count: gauge.cpuCount }} CPUs`,
            },
          )}`
        : gt`Work waits for a CPU or disk, so agents run slowly.`
      : gauge.key === "memory"
        ? gauge.tone === "none"
          ? gt`${{ available: formatBytes(gauge.availableMemoryBytes) }} available`
          : gt`Agents wait while the system frees up memory.`
        : gt`Where T3 Code keeps its data and worktrees`;
  const fill =
    gauge.tone === "severe"
      ? tokens.failed
      : gauge.tone === "elevated"
        ? tokens.needsInputText
        : tokens.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }}: ${{ value }}`}
      onPress={() => Dialog.alert(label, `${value}\n${description}`)}
      className={cn(
        "min-h-[52px] justify-center gap-1.5 px-2.5 py-2",
        !props.stacked && "min-w-0 flex-1",
        props.separated && (props.stacked ? "border-t" : "border-l"),
      )}
      style={({ pressed }) => ({
        borderLeftColor: tokens.hairline,
        borderTopColor: tokens.hairline,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View className="flex-row items-center justify-between gap-1">
        <Text
          numberOfLines={1}
          className="min-w-0 shrink text-xs"
          style={{ color: tokens.cardMuted }}
        >
          {label}
        </Text>
        <Text className="shrink-0 text-xs" style={{ color: tokens.foreground }}>
          {gauge.fill === null ? "–" : `${gauge.fill}%`}
        </Text>
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="h-1 overflow-hidden rounded-full"
        style={{ backgroundColor: tokens.hairline }}
      >
        {gauge.fill !== null && gauge.fill > 0 ? (
          <View
            className="h-1 rounded-full"
            style={{ width: `${Math.max(gauge.fill, 2)}%`, backgroundColor: fill }}
          />
        ) : null}
      </View>
    </Pressable>
  );
}
