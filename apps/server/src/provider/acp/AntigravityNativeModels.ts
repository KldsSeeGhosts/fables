import type * as Acp from "effect-acp/compat";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import { flattenSelectChoices } from "@t3tools/provider-acp/server/sessionConfig";

type ConfigOptions = ReadonlyArray<Acp.SessionConfigOption>;
type SelectConfig = Extract<Acp.SessionConfigOption, { type: "select" }>;
type LegacyModels = Acp.NewSessionResponse["models"];
type ModelOption = Pick<Acp.SessionConfigSelectOption, "value" | "name">;

export const ANTIGRAVITY_NATIVE_THINKING_ID = "thinking_level";
const LEVEL_LABELS: Readonly<Record<string, string>> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};
const LEVEL_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/;
const LABEL_SUFFIX = /\s*\((minimal|low|medium|high|xhigh|extra high|max)\)$/i;

export function antigravityNativeModelConfig(options: ConfigOptions | null | undefined) {
  return (
    findModelConfigOption(options) ??
    options?.find(
      (option): option is SelectConfig => option.id === "model" && option.type === "select",
    )
  );
}

export function antigravityLegacyModelOptions(models: LegacyModels) {
  return models?.availableModels.map(({ modelId, name }) => ({ value: modelId, name })) ?? [];
}

function modelLabel({ value, name }: ModelOption) {
  const trimmed = name.trim();
  const idSuffix = ` (${value})`;
  return trimmed.endsWith(idSuffix) ? trimmed.slice(0, -idSuffix.length) : trimmed;
}

export function antigravityCombinedLevel(model: string, family: string) {
  return model.startsWith(`${family}-`) ? model.slice(family.length + 1) : undefined;
}

type NativeFamily = {
  readonly slug: string;
  readonly name: string;
  readonly modelId?: string;
  readonly routes: ReadonlyArray<{ readonly modelId: string; readonly level: string }>;
};

export function antigravityNativeModelList(
  configOptions: ConfigOptions | null | undefined,
  legacyModels: LegacyModels,
  hasThinkingConfig: boolean,
) {
  const config = antigravityNativeModelConfig(configOptions);
  const current = config?.currentValue ?? legacyModels?.currentModelId;
  const entries = config
    ? flattenSelectChoices(config.options)
    : antigravityLegacyModelOptions(legacyModels);
  const models = [
    ...new Map(
      entries.filter(({ value }) => value.trim()).map((entry) => [entry.value, entry]),
    ).values(),
  ];
  const candidates = models.map((entry) => {
    const title = modelLabel(entry);
    const idLevel = LEVEL_SUFFIX.exec(entry.value)?.[1];
    const suffix = LABEL_SUFFIX.exec(title);
    const labelLevel = suffix?.[1]?.toLowerCase().replace("extra high", "xhigh");
    return {
      id: entry.value,
      title,
      name: title.replace(LABEL_SUFFIX, ""),
      idLevel,
      labelLevel,
      family: idLevel === undefined ? entry.value : entry.value.slice(0, -(idLevel.length + 1)),
    };
  });
  // A split family can itself end in a level word. Use its advertised label and sibling
  // routes to tell it apart from combined IDs when the agent also exposes a thinking control.
  const combined = candidates.filter(
    ({ idLevel, labelLevel, family, name, title, id }) =>
      idLevel !== undefined &&
      (idLevel === labelLevel ||
        candidates.some(
          (other) => other.id !== id && other.family === family && other.name === name,
        ) ||
        (!hasThinkingConfig && !title.toLowerCase().endsWith(` ${idLevel}`))),
  );
  const combinedById = new Map(combined.map((entry) => [entry.id, entry]));
  const families = new Map<string, NativeFamily>();
  for (const entry of candidates) {
    const labelledFamilies = entry.labelLevel
      ? new Set(combined.filter((route) => route.name === entry.name).map((route) => route.family))
      : undefined;
    const route = combinedById.get(entry.id);
    const slug =
      route?.family ?? (labelledFamilies?.size === 1 ? [...labelledFamilies][0]! : entry.id);
    const family = families.get(slug) ?? {
      slug,
      name: route || slug !== entry.id ? entry.name : entry.title,
      routes: [],
    };
    const level = route?.idLevel ?? (slug !== entry.id ? entry.labelLevel : undefined);
    families.set(
      slug,
      level === undefined
        ? { ...family, modelId: entry.id }
        : { ...family, routes: [...family.routes, { modelId: entry.id, level }] },
    );
  }
  return { config, current, families: [...families.values()] };
}

export function antigravityNativeCombinedThinking(
  family: NativeFamily,
  defaultModel: string | undefined,
): SelectConfig {
  return {
    id: ANTIGRAVITY_NATIVE_THINKING_ID,
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue:
      family.routes.find((route) => route.modelId === defaultModel)?.level ??
      (family.modelId === undefined ? (family.routes[0]?.level ?? "") : ""),
    options: family.routes.map(({ level }) => ({
      value: level,
      name: LEVEL_LABELS[level] ?? level,
    })),
  };
}

export function findAntigravityNativeFamily(
  families: ReadonlyArray<NativeFamily>,
  model: string | undefined,
) {
  return families.find(
    ({ slug, routes }) => slug === model || routes.some((route) => route.modelId === model),
  );
}

export function resolveAntigravityNativeFamily(
  families: ReadonlyArray<NativeFamily>,
  model: string,
) {
  return (
    findAntigravityNativeFamily(families, model) ??
    families
      .filter(
        (family) =>
          family.routes.length === 0 && antigravityCombinedLevel(model, family.slug) !== undefined,
      )
      .reduce<NativeFamily | undefined>(
        (longest, family) =>
          !longest || family.slug.length > longest.slug.length ? family : longest,
        undefined,
      )
  );
}
