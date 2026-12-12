import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ResolvedKeybindingsConfig,
  type RuntimeMode,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import { converter } from "culori";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";

import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerEffortColumn, ComposerPickerFooter } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";
import type { PromptUltrathink, TraitsSelectionInput } from "./TraitsPicker";

const activeInstanceId = ProviderInstanceId.make("claude");
const driverCycle = ["claude", "codex", "cursor", "opencode", "acpRegistry"] as const;

function snapshotFor(index: number): ServerProvider {
  const driver = ProviderDriverKind.make(driverCycle[index % driverCycle.length]!);
  const instanceId = index === 0 ? activeInstanceId : ProviderInstanceId.make(`provider-${index}`);
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as ServerProvider;
}

function providerSnapshots(count: number): ReadonlyArray<ServerProvider> {
  return Array.from({ length: count }, (_, index) => snapshotFor(index));
}

function pickerModels(count: number, sharedName?: string) {
  return new Map(
    providerSnapshots(count).map((snapshot, index) => [
      snapshot.instanceId,
      sharedName && index > 0
        ? [{ slug: `model-${index}`, name: sharedName }]
        : index === 0
          ? [
              {
                slug: "opus",
                name: "Claude Opus 4.7 with an intentionally long display name",
              },
              { slug: "sonnet", name: "Claude Sonnet 4.6" },
            ]
          : [
              {
                slug: `model-${index}`,
                name: `Provider ${index} model with a long display name`,
              },
            ],
    ]),
  );
}

const SEVEN_LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
  { id: "ultra", label: "Ultra" },
  { id: "persistent", label: "persistent" },
];

const cyberAccess: ProviderOptionDescriptor = {
  id: "cyberAccessProgram",
  label: "Cyber Access",
  type: "select",
  currentValue: "standard",
  options: [
    { id: "standard", label: "Standard", isDefault: true },
    { id: "trusted", label: "Trusted" },
  ],
};

function effortModels(
  speed: "boolean" | "tier" | "multi",
  codexLike = false,
): ReadonlyArray<ServerProviderModel> {
  const speedDescriptors: ReadonlyArray<ProviderOptionDescriptor> =
    speed === "boolean"
      ? [{ id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false }]
      : [
          {
            id: "serviceTier",
            label: "Service Tier",
            type: "select",
            currentValue: "standard",
            options: [
              { id: "standard", label: "Standard" },
              { id: "fast", label: "Fast" },
              ...(speed === "multi" ? [{ id: "priority", label: "Priority" }] : []),
            ],
          },
        ];
  const capabilities = createModelCapabilities({
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        role: "reasoning",
        currentValue: "medium",
        options: codexLike
          ? SEVEN_LEVELS
          : [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High" },
            ],
        promptInjectedValues: ["ultrathink"],
      },
      ...speedDescriptors,
      ...(codexLike ? [cyberAccess] : []),
      { id: "ultracode", label: "Ultracode", type: "boolean", currentValue: false },
      {
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        currentValue: "200k",
        options: [
          { id: "200k", label: "200K" },
          { id: "1m", label: "1M" },
        ],
      },
      { id: "autoApprove", label: "Auto-approve tools", type: "boolean", currentValue: false },
    ],
  });
  return [
    {
      slug: "opus",
      name: "Claude Opus 4.7 with an intentionally long display name",
      isCustom: false,
      capabilities,
    },
    {
      slug: "sonnet",
      name: "Claude Sonnet 4.6",
      isCustom: false,
      capabilities,
    },
  ];
}

const speedOnlyModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "opus",
    name: "Claude Opus 4.7 with an intentionally long display name",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
            { id: "priority", label: "Priority" },
          ],
        },
      ],
    }),
  },
];

const noEffortModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "opus",
    name: "Claude Opus 4.7 with an intentionally long display name",
    isCustom: false,
    capabilities: null,
  },
];

function CompactPickerFixture(props: {
  providerCount?: number;
  effort?: "full" | "empty" | "none" | "speedOnly";
  speed?: "boolean" | "tier" | "multi";
  keybindings?: ResolvedKeybindingsConfig;
  initialModel?: string;
  initialModelOptions?: ReadonlyArray<ProviderOptionSelection>;
  promptUltrathink?: PromptUltrathink;
  composerOwned?: boolean;
  chatGptSharing?: boolean;
  codexLike?: boolean;
  sharedModelName?: string;
  models?: ReadonlyArray<ServerProviderModel>;
  multiSelect?: boolean;
  onModelOptionsChange?: (next: ReadonlyArray<ProviderOptionSelection>) => void;
}) {
  const providerCount = props.providerCount ?? 3;
  const [model, setModel] = useState(props.initialModel ?? "opus");
  const [modelOptions, setModelOptions] = useState<ReadonlyArray<ProviderOptionSelection>>(
    props.initialModelOptions ?? [],
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("full-access");
  const snapshots = providerSnapshots(providerCount).map((snapshot, index) =>
    index === 0 && props.chatGptSharing
      ? { ...snapshot, auth: { ...snapshot.auth, subscriptionSharing: true } }
      : snapshot,
  );
  const entries = deriveProviderInstanceEntries(snapshots);
  const traits: TraitsSelectionInput = {
    provider: ProviderDriverKind.make("claude"),
    instanceId: activeInstanceId,
    models:
      props.models ??
      (props.effort === "empty"
        ? noEffortModels
        : props.effort === "speedOnly"
          ? speedOnlyModels
          : effortModels(props.speed ?? "boolean", props.codexLike)),
    model,
    modelOptions,
    ...(props.promptUltrathink ? { promptUltrathink: props.promptUltrathink } : {}),
    onModelOptionsChange: (next) => {
      props.onModelOptionsChange?.(next ?? []);
      setModelOptions(next ?? []);
    },
  };
  const composerOwned = props.composerOwned ?? true;
  const effortColumn =
    props.effort === "none" || props.effort === "speedOnly" ? undefined : (
      <ComposerEffortColumn traits={traits} optionsOnly={props.multiSelect === true} />
    );
  return (
    <div className="fixed bottom-4 left-4">
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={activeInstanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        keybindings={props.keybindings ?? []}
        modelOptionsByInstance={pickerModels(providerCount, props.sharedModelName)}
        {...(composerOwned ? { isComposerOwned: true } : {})}
        triggerAriaLabel="Choose model"
        effortColumn={effortColumn}
        {...(composerOwned
          ? {
              footer: (
                <ComposerPickerFooter
                  traits={props.effort === "none" ? null : traits}
                  runtimeMode={runtimeMode}
                  runtimeModeOptions={runtimeModeOptions.map((mode) =>
                    resolveRuntimeModeOption(mode),
                  )}
                  onRuntimeModeChange={setRuntimeMode}
                />
              ),
            }
          : {})}
        onAddProvider={() => {}}
        {...(props.multiSelect ? { onToggleModel: () => {} } : {})}
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </div>
  );
}

type Rgba = { r: number; g: number; b: number; a: number };
const toRgb = converter("rgb");

function parseColor(color: string): Rgba {
  const rgb = toRgb(color);
  if (!rgb) throw new Error(`Unsupported computed color: ${color}`);
  return { r: rgb.r, g: rgb.g, b: rgb.b, a: rgb.alpha ?? 1 };
}

function composite(color: Rgba, background: Rgba): Rgba {
  const alpha = color.a + background.a * (1 - color.a);
  if (alpha === 0) return { r: 1, g: 1, b: 1, a: 1 };
  return {
    r: (color.r * color.a + background.r * background.a * (1 - color.a)) / alpha,
    g: (color.g * color.a + background.g * background.a * (1 - color.a)) / alpha,
    b: (color.b * color.a + background.b * background.a * (1 - color.a)) / alpha,
    a: alpha,
  };
}

function splitCssLayers(value: string): Array<string> {
  const layers: Array<string> = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) {
      layers.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  layers.push(value.slice(start).trim());
  return layers;
}

function ownBackgroundColors(element: Element): Array<Rgba> {
  const style = getComputedStyle(element);
  const colors: Array<Rgba> = [];
  if (style.backgroundImage !== "none") {
    const firstLayer = splitCssLayers(style.backgroundImage)[0] ?? "";
    const stops = firstLayer.match(/(?:rgba?|oklab|oklch|lab|lch|hsla?)\([^)]*\)|#[0-9a-f]{3,8}/gi);
    if (stops) colors.push(...stops.map(parseColor));
  }
  const backgroundColor = parseColor(style.backgroundColor);
  if (backgroundColor.a > 0) colors.push(backgroundColor);
  return colors;
}

/** Candidate fills under text, with gradients read as their endpoint alternatives. */
function effectiveBackgrounds(element: Element): Array<Rgba> {
  const under = element.parentElement
    ? effectiveBackgrounds(element.parentElement)
    : [{ r: 1, g: 1, b: 1, a: 1 }];
  const own = ownBackgroundColors(element);
  if (own.length === 0) return under;
  return own.flatMap((color) =>
    color.a >= 1 ? [{ ...color, a: 1 }] : under.map((background) => composite(color, background)),
  );
}

function luminance(color: Rgba): number {
  const [r, g, b] = [color.r, color.g, color.b].map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(first: Rgba, second: Rgba): number {
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

function contrastWithOpacity(ink: Rgba, opacity: number, element: Element): number {
  return Math.min(
    ...effectiveBackgrounds(element).map((background) =>
      contrast(composite({ ...ink, a: ink.a * opacity }, background), background),
    ),
  );
}

function minimumTextContrast(element: Element): number {
  const style = getComputedStyle(element);
  return contrastWithOpacity(parseColor(style.color), Number(style.opacity), element);
}

function minimumGraphicContrast(element: Element): number {
  const style = getComputedStyle(element);
  return contrastWithOpacity(
    parseColor(style.fill === "none" ? style.color : style.fill),
    Number(style.opacity),
    element,
  );
}

function visibleIntersection(element: Element, container: Element) {
  const rect = element.getBoundingClientRect();
  const bounds = container.getBoundingClientRect();
  return {
    width: Math.max(0, Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left)),
    height: Math.max(0, Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top)),
  };
}

function clippingContainers(element: Element): Array<Element> {
  const containers: Array<Element> = [];
  for (let current = element.parentElement; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (
      ["auto", "scroll", "hidden", "clip"].includes(style.overflowX) ||
      ["auto", "scroll", "hidden", "clip"].includes(style.overflowY)
    ) {
      containers.push(current);
    }
    if (current.dataset.slot === "popover-popup") break;
  }
  return containers;
}

function expectRenderedIntersection(element: Element, label: string) {
  const rect = element.getBoundingClientRect();
  expect(rect.width, `${label} width`).toBeGreaterThan(0);
  expect(rect.height, `${label} height`).toBeGreaterThan(0);
  for (const container of clippingContainers(element)) {
    const visible = visibleIntersection(element, container);
    expect(visible.width, `${label} visible width`).toBeGreaterThanOrEqual(rect.width - 1);
    expect(visible.height, `${label} visible height`).toBeGreaterThanOrEqual(rect.height - 1);
  }
}

function restoreSystemTheme(): Disposable {
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      applyThemePalette("system", "light");
    },
  };
}

function popupElement() {
  const popup = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
  expect(popup).not.toBeNull();
  return popup!;
}

async function settledPopupElement() {
  const popup = popupElement();
  await vi.waitFor(() => {
    const style = getComputedStyle(popup);
    expect([style.transform, style.scale].join("|")).toBe("none|none");
  });
  return popup;
}

function expectBefore(before: Element, after: Element) {
  expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
}

it("lays out the compact chat picker with search, provider row, list, effort keys, and footer", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();
  const popup = await settledPopupElement();
  expect(popup.offsetWidth).toBeLessThanOrEqual(386);
  expect(popup.offsetWidth).toBeGreaterThan(320);
  expect(
    document.querySelector<HTMLElement>("[data-model-picker-content]")!.parentElement!.offsetHeight,
  ).toBe(400);

  const toolbar = document.querySelector<HTMLElement>('[data-model-picker-sidebar="true"]')!;
  expect(toolbar.dataset.layout).toBe("horizontal");
  const firstModel = document.querySelector<HTMLElement>('[role="option"]');
  const effort = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  const footer = document.querySelector<HTMLElement>("[data-model-picker-footer]")!;
  expect(firstModel).not.toBeNull();
  expectBefore(search.element(), toolbar);
  expectBefore(toolbar, firstModel!);
  expectBefore(firstModel!, effort);
  expectBefore(effort, footer);

  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).toBeVisible();
  await expect
    .element(page.getByRole("radio", { name: "Medium" }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByRole("button", { name: "Fast", exact: true }))
    .toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByRole("button", { name: "Ultracode" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Permissions: Full access/ }))
    .toBeVisible();
  await expect.element(page.getByText("No effort levels")).not.toBeInTheDocument();
});

it("searches, selects a model, and moves focus to its effort keys", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const search = page.getByPlaceholder("Search models...");
  await search.fill("sonnet");
  await expect.element(page.getByRole("option", { name: /Claude Opus/ })).not.toBeInTheDocument();
  await page.getByRole("option", { name: /Claude Sonnet/ }).click();

  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  expect(trigger?.textContent).toContain("Sonnet 4.6");
});

it("represents a boolean fast mode and a binary service tier as one on/off key", async () => {
  await page.viewport(900, 800);
  await using screen = await render(<CompactPickerFixture speed="tier" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const fastKeys = screen.getByRole("button", { name: "Fast", exact: true });
  await expect.element(fastKeys).toHaveLength(1);
  await expect.element(page.getByRole("radio", { name: "Standard" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("radio", { name: "Fast", exact: true }))
    .not.toBeInTheDocument();

  const fast = page.getByRole("button", { name: "Fast", exact: true });
  await fast.click();
  await expect.element(fast).toHaveAttribute("aria-pressed", "true");
  await fast.click();
  await expect.element(fast).toHaveAttribute("aria-pressed", "false");
});

it("keeps every supported dynamic option, including additional service tiers", async () => {
  await page.viewport(900, 800);
  await using screen = await render(<CompactPickerFixture speed="multi" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  await page.getByRole("radio", { name: "High" }).click();
  await expect
    .element(page.getByRole("radio", { name: "High" }))
    .toHaveAttribute("aria-checked", "true");

  await expect.element(screen.getByRole("button", { name: "Context Window: 200K" })).toBeVisible();
  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");
  const serviceTier = page.getByRole("radiogroup", { name: "Service Tier" });
  await expect.element(serviceTier).toBeVisible();
  await expect.element(serviceTier.getByRole("radio")).toHaveLength(3);
  await expect.element(page.getByRole("button", { name: "Ultracode" })).toBeVisible();
});

it("keeps Cyber Access out of the deck, moves Persistent and Fast to the footer, and lays six levels in one row", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture codexLike speed="tier" />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await settledPopupElement();

  const effort = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  expect(effort.textContent).not.toContain("Cyber Access");
  expect(effort.textContent?.toLowerCase()).not.toContain("persistent");
  expect(effort.querySelector("[data-fast-key]")).toBeNull();
  const fast = page.getByRole("button", { name: "Fast", exact: true });
  await expect.element(fast).toHaveAttribute("aria-pressed", "false");
  expect(fast.element().textContent).toBe("");
  expect(fast.element().closest("[data-model-picker-footer]")).not.toBeNull();
  const persistent = page.getByRole("button", { name: "Persistent", exact: true });
  await expect.element(persistent).toHaveAttribute("aria-pressed", "false");
  const permissions = document.querySelector<HTMLElement>("[data-composer-permissions-trigger]")!;
  expect(persistent.element().getBoundingClientRect().right).toBeLessThan(
    permissions.getBoundingClientRect().left,
  );

  const group = page.getByRole("radiogroup", { name: "Effort" }).element();
  const levels = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
  expect(levels.map((level) => level.textContent)).toEqual([
    "Low",
    "Medium",
    "High",
    "Extra High",
    "Max",
    "Ultra",
  ]);
  expect(new Set(levels.map((level) => Math.round(level.getBoundingClientRect().top))).size).toBe(
    1,
  );
  expect(group.getBoundingClientRect().width).toBeGreaterThanOrEqual(
    effort.getBoundingClientRect().width - 33,
  );
  for (const level of levels) {
    const label = level.querySelector("span")!;
    expect(label.scrollWidth, level.textContent ?? "").toBeLessThanOrEqual(label.clientWidth);
  }
});

it("splits six levels into two readable rows in a narrow window", async () => {
  await page.viewport(320, 700);
  await using _screen = await render(<CompactPickerFixture codexLike speed="tier" />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await settledPopupElement();

  const levels = Array.from(
    page
      .getByRole("radiogroup", { name: "Effort" })
      .element()
      .querySelectorAll<HTMLElement>('[role="radio"]'),
  );
  expect(levels).toHaveLength(6);
  expect(new Set(levels.map((level) => Math.round(level.getBoundingClientRect().top))).size).toBe(
    2,
  );
  for (const level of levels) {
    const label = level.querySelector("span")!;
    expect(label.scrollWidth, level.textContent ?? "").toBeLessThanOrEqual(label.clientWidth);
  }
  // The footer's toggles scroll sideways rather than wrap.
  const persistent = page.getByRole("button", { name: "Persistent", exact: true }).element();
  await act(() => persistent.scrollIntoView({ inline: "nearest" }));
  expectRenderedIntersection(persistent, "Persistent");
});

const persistentLevels = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High", isDefault: true },
  { id: "persistent", label: "persistent" },
];

function persistentModels(): ReadonlyArray<ServerProviderModel> {
  const capabilities = (options: ReadonlyArray<{ id: string; label: string }>) =>
    createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          role: "reasoning",
          currentValue: "high",
          options: [...options],
          promptInjectedValues: ["ultrathink"],
        },
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
      ],
    });
  return [
    {
      slug: "opus",
      name: "Claude Opus 4.7 with an intentionally long display name",
      isCustom: false,
      capabilities: capabilities(persistentLevels),
    },
    {
      slug: "sonnet",
      name: "Claude Sonnet 4.6",
      isCustom: false,
      capabilities: capabilities(persistentLevels.filter((level) => level.id !== "persistent")),
    },
  ];
}

const optionValue = (
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  id: string,
): unknown => options?.find((option) => option.id === id)?.value;

it("treats Persistent as an exclusive level that remembers the level before it", async () => {
  await page.viewport(900, 800);
  const changes: Array<ReadonlyArray<ProviderOptionSelection>> = [];
  await using _screen = await render(
    <CompactPickerFixture
      models={persistentModels()}
      onModelOptionsChange={(next) => changes.push(next)}
    />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  const persistent = page.getByRole("button", { name: "Persistent", exact: true });
  const fast = page.getByRole("button", { name: "Fast", exact: true });

  await page.getByRole("radio", { name: "Low" }).click();
  expect(optionValue(changes.at(-1), "effort")).toBe("low");

  await persistent.click();
  expect(optionValue(changes.at(-1), "effort")).toBe("persistent");
  await expect.element(persistent).toHaveAttribute("aria-pressed", "true");
  expect(document.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
  await expect.element(page.getByRole("radio", { name: "Low" })).toHaveAttribute("tabindex", "0");

  await fast.click();
  expect(optionValue(changes.at(-1), "serviceTier")).toBe("fast");
  expect(optionValue(changes.at(-1), "effort")).toBe("persistent");
  await expect.element(fast).toHaveAttribute("aria-pressed", "true");

  await persistent.click();
  expect(optionValue(changes.at(-1), "effort")).toBe("low");
  expect(optionValue(changes.at(-1), "serviceTier")).toBe("fast");
  await expect.element(persistent).toHaveAttribute("aria-pressed", "false");
  await expect
    .element(page.getByRole("radio", { name: "Low" }))
    .toHaveAttribute("aria-checked", "true");

  await persistent.click();
  await page.getByRole("radio", { name: "Medium" }).click();
  expect(optionValue(changes.at(-1), "effort")).toBe("medium");
  await expect.element(persistent).toHaveAttribute("aria-pressed", "false");
});

it("turns a saved Persistent off to the default level and follows model switches", async () => {
  await page.viewport(900, 800);
  const changes: Array<ReadonlyArray<ProviderOptionSelection>> = [];
  await using _screen = await render(
    <CompactPickerFixture
      models={persistentModels()}
      initialModelOptions={[{ id: "effort", value: "persistent" }]}
      onModelOptionsChange={(next) => changes.push(next)}
    />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  const persistent = page.getByRole("button", { name: "Persistent", exact: true });
  await expect.element(persistent).toHaveAttribute("aria-pressed", "true");

  await persistent.click();
  expect(optionValue(changes.at(-1), "effort")).toBe("high");
  await expect
    .element(page.getByRole("radio", { name: /^High/ }))
    .toHaveAttribute("aria-checked", "true");

  await page.getByRole("option", { name: /Claude Sonnet/ }).click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-chat-provider-model-picker]")?.textContent).toContain(
      "Sonnet 4.6",
    ),
  );
  await expect.element(page.getByRole("radio", { name: /^High/ })).toBeVisible();
  await expect.element(persistent).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Fast", exact: true })).toBeVisible();
});

it("disables Persistent while an ultrathink prompt owns the level", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(
    <CompactPickerFixture models={persistentModels()} promptUltrathink="body" />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect
    .element(page.getByRole("button", { name: "Persistent", exact: true }))
    .toBeDisabled();
});

it("hides favorite and shortcut controls on resting rows until hover or keyboard highlight", async () => {
  await page.viewport(900, 800);
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "modelPicker.jump.1" },
    { key: "mod+2", command: "modelPicker.jump.2" },
  ]);
  await using _screen = await render(<CompactPickerFixture keybindings={keybindings} />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await settledPopupElement();

  const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const actions = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-model-row-actions]")!;
  for (const row of rows) {
    expect(getComputedStyle(actions(row)).opacity, row.textContent ?? "").toBe("0");
    expect(row.querySelector("button[aria-label$='favorites']")).not.toBeNull();
  }
  expect(rows[0]!.querySelector("[data-slot='kbd']")).not.toBeNull();

  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(rows[1]!.hasAttribute("data-highlighted")).toBe(true));
  await vi.waitFor(() => expect(getComputedStyle(actions(rows[1]!)).opacity).toBe("1"));
  expect(getComputedStyle(actions(rows[0]!)).opacity).toBe("0");

  await userEvent.hover(rows[0]!);
  await vi.waitFor(() => expect(getComputedStyle(actions(rows[0]!)).opacity).toBe("1"));
});

it("keeps Cyber Access in the full effort column outside the compact popup", async () => {
  await page.viewport(900, 800);
  const traits: TraitsSelectionInput = {
    provider: ProviderDriverKind.make("claude"),
    instanceId: activeInstanceId,
    models: effortModels("tier", true),
    model: "opus",
    modelOptions: [],
    onModelOptionsChange: () => {},
  };
  await using screen = await render(<ComposerEffortColumn traits={traits} />);
  await expect.element(screen.getByText("Cyber Access")).toBeVisible();
});

it("omits Cyber Access from the options-only multi-model column and keeps other options editable", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture codexLike speed="tier" multiSelect />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await settledPopupElement();

  const column = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  expect(column.querySelector('[role="radio"]')).toBeNull();
  await expect.element(page.getByRole("button", { name: /Cyber Access/ })).not.toBeInTheDocument();

  const contextWindow = page.getByRole("button", { name: "Context Window: 200K" });
  await expect.element(contextWindow).toBeVisible();
  expect(contextWindow.element().closest("[data-model-picker-effort]")).not.toBeNull();
  await contextWindow.click();
  await page.getByRole("menuitemradio", { name: "1M" }).click();
  await expect.element(page.getByRole("button", { name: "Context Window: 1M" })).toBeVisible();

  await userEvent.click(page.getByText("Auto-approve tools"));
  await expect
    .element(page.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");
});

it("shows one-line model rows with a provider icon, naming the provider only for repeated names", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(
    <CompactPickerFixture providerCount={3} sharedModelName="Shared Model" />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("model");

  const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const shared = rows.filter((row) => row.textContent?.includes("Shared Model"));
  expect(shared).toHaveLength(2);
  expect(shared[0]!.textContent).not.toBe(shared[1]!.textContent);
  for (const row of rows) {
    expect(
      row.querySelector("svg, img, [data-provider-icon]"),
      row.textContent ?? "",
    ).not.toBeNull();
    expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(36);
  }
  await search.fill("sonnet");
  const sonnet = page.getByRole("option", { name: /Claude Sonnet/ }).element();
  expect(sonnet.textContent).not.toContain("Claude Sonnet 4.6Claude");
});

it("hides the effort deck when the selected model has no supported controls", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture effort="empty" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const effort = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  expect(effort).not.toBeNull();
  expect(effort.getBoundingClientRect().height).toBe(0);
  await expect.element(page.getByText("No effort levels")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: /Permissions: Full access/ }))
    .toBeVisible();
});

it("keeps favorites and add-provider reachable while many provider icons scroll horizontally", async () => {
  await page.viewport(420, 700);
  await using _screen = await render(<CompactPickerFixture providerCount={14} />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const popup = await settledPopupElement();
  const popupRect = popup.getBoundingClientRect();
  expect(popupRect.left).toBeGreaterThanOrEqual(0);
  expect(popupRect.right).toBeLessThanOrEqual(window.innerWidth + 1);
  expect(popupRect.width).toBeLessThanOrEqual(386);

  const scroller = document.querySelector<HTMLElement>("[data-model-picker-provider-scroll]")!;
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  await expect.element(page.getByRole("button", { name: "Favorites" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Add provider" })).toBeVisible();

  const modelRow = document.querySelector<HTMLElement>('[role="option"]')!;
  expect(modelRow.getBoundingClientRect().right).toBeLessThanOrEqual(popupRect.right + 1);
});

it("shows saved effort as read-only values when the selected model is unsupported", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(
    <CompactPickerFixture
      initialModel="missing-model"
      initialModelOptions={[{ id: "effort", value: "high" }]}
    />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();

  const effort = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  expect(effort.textContent).toContain("Effort");
  expect(effort.textContent).toContain("high");
  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).not.toBeInTheDocument();
  expect(effort.querySelector("button, input")).toBeNull();
  await expect
    .element(page.getByRole("button", { name: /Permissions: Full access/ }))
    .toBeVisible();
});

it("keeps ultrathink-in-prompt effort levels locked with its explanation", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture promptUltrathink="body" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  await expect.element(page.getByText(/Remove it to change this option/)).toBeVisible();
  for (const radio of Array.from(
    document.querySelectorAll<HTMLElement>('[role="radio"][data-effort-level]'),
  )) {
    expect(radio).toBeDisabled();
  }
});

it("keeps non-composer pickers vertical and free of the composer footer", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture composerOwned={false} effort="none" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const toolbar = document.querySelector<HTMLElement>('[data-model-picker-sidebar="true"]');
  expect(toolbar?.dataset.layout).toBe("vertical");
  expect(document.querySelector("[data-model-picker-footer]")).toBeNull();
});

it("keeps the ChatGPT plan notice inside the fixed picker list", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture chatGptSharing />);
  await page.getByRole("button", { name: "Choose model" }).click();

  await expect.element(page.getByText("Using ChatGPT plan")).toBeVisible();
  const notice = page.getByText("Using ChatGPT plan").element();
  expect(notice.closest("[data-model-picker-content]")).not.toBeNull();
  expect(
    document.querySelector<HTMLElement>("[data-model-picker-content]")!.parentElement!.offsetHeight,
  ).toBe(400);
});

it("fits a narrow window while labels truncate and controls wrap inside the popup", async () => {
  await page.viewport(320, 700);
  await using _screen = await render(<CompactPickerFixture providerCount={14} speed="multi" />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const popupRect = (await settledPopupElement()).getBoundingClientRect();
  expect(popupRect.left).toBeGreaterThanOrEqual(-1);
  expect(popupRect.right).toBeLessThanOrEqual(window.innerWidth + 1);
  expect(popupRect.width).toBeLessThanOrEqual(window.innerWidth);

  const scroller = document.querySelector<HTMLElement>("[data-model-picker-provider-scroll]")!;
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  const firstModel = document.querySelector<HTMLElement>('[role="option"]')!;
  expect(firstModel.getBoundingClientRect().right).toBeLessThanOrEqual(popupRect.right + 1);
  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).toBeVisible();
  await expect.element(page.getByRole("radiogroup", { name: "Service Tier" })).toBeVisible();
  const permissions = document.querySelector<HTMLElement>("[data-composer-permissions-trigger]")!;
  expect(permissions.getBoundingClientRect().right).toBeLessThanOrEqual(popupRect.right + 1);
  expect(permissions.getBoundingClientRect().bottom).toBeLessThanOrEqual(popupRect.bottom + 1);

  await page.getByRole("button", { name: "Context Window: 200K" }).click();
  const optionMenu = document.querySelector<HTMLElement>("[data-model-picker-option-menu]");
  await expect.element(page.getByRole("menuitemradio", { name: "1M" })).toBeVisible();
  const optionRect = optionMenu!.getBoundingClientRect();
  expect(optionRect.left).toBeGreaterThanOrEqual(0);
  expect(optionRect.right).toBeLessThanOrEqual(window.innerWidth + 1);
  await userEvent.keyboard("{Escape}");
});

it("fits a short window without covering the footer or clipping the popup", async () => {
  await page.viewport(430, 340);
  await using _screen = await render(<CompactPickerFixture providerCount={8} />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const popup = await settledPopupElement();
  const popupRect = popup.getBoundingClientRect();
  expect(popupRect.top).toBeGreaterThanOrEqual(-1);
  expect(popupRect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  expect(popupRect.height).toBeLessThan(352);

  const search = page.getByPlaceholder("Search models...");
  const footer = document.querySelector<HTMLElement>("[data-model-picker-footer]")!;
  await expect.element(search).toBeVisible();
  expect(footer.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  expect(footer.getBoundingClientRect().top).toBeGreaterThanOrEqual(popupRect.top);
  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Claude Sonnet/ })).toBeInTheDocument();
});

it("keeps the footer and scrollable sections usable in a very short window", async () => {
  await page.viewport(430, 200);
  await using _screen = await render(<CompactPickerFixture providerCount={8} />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const popupRect = (await settledPopupElement()).getBoundingClientRect();
  expect(popupRect.top).toBeGreaterThanOrEqual(-1);
  expect(popupRect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  const footer = document.querySelector<HTMLElement>("[data-model-picker-footer]")!;
  const effort = document.querySelector<HTMLElement>("[data-model-picker-effort]")!;
  const list = document.querySelector<HTMLElement>(
    "[data-model-picker-content] [data-slot='combobox-list']",
  )!;
  expect(footer.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  expect(list.getBoundingClientRect().height).toBeGreaterThan(24);
  expect(effort.getBoundingClientRect().height).toBeGreaterThan(0);
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).toBeVisible();
  const effortRect = effort.getBoundingClientRect();
  const selectedKey = document.querySelector<HTMLElement>(
    '[data-effort-level][data-checked="true"]',
  )!;
  const selectedKeyRect = selectedKey.getBoundingClientRect();
  expect(selectedKeyRect.top).toBeGreaterThanOrEqual(effortRect.top - 1);
  expect(selectedKeyRect.bottom).toBeLessThanOrEqual(effortRect.bottom + 1);
  expect(effort.scrollHeight).toBeGreaterThan(effort.clientHeight);
  const option = document.querySelector<HTMLElement>(
    '[data-effort-row][aria-label^="Context Window"]',
  )!;
  await act(() => option.scrollIntoView({ block: "nearest" }));
  const optionRect = option.getBoundingClientRect();
  expect(optionRect.top).toBeGreaterThanOrEqual(effortRect.top - 1);
  expect(optionRect.bottom).toBeLessThanOrEqual(effortRect.bottom + 1);
});

it.each([
  [320, 200],
  [430, 200],
] as const)("keeps a complete model row visible and selectable at %ix%i", async (width, height) => {
  await page.viewport(width, height);
  await using _screen = await render(<CompactPickerFixture providerCount={8} speed="tier" />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const popup = await settledPopupElement();
  expect(popup.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1);

  const firstOption = document.querySelector<HTMLElement>('[role="option"]')!;
  expectRenderedIntersection(firstOption, "first model row");
  const controls: Array<[string, Element | null]> = [
    ["search input", document.querySelector("input[data-slot='combobox-input']")],
    ["favorites", document.querySelector('[data-model-picker-provider="favorites"] button')],
    [
      "selected provider",
      document.querySelector('[data-model-picker-sidebar] button[aria-pressed="true"]'),
    ],
    ["add provider", document.querySelector('button[aria-label="Add provider"]')],
    ["selected effort", document.querySelector('[data-effort-level][data-checked="true"]')],
    ["Fast", document.querySelector("[data-fast-key]")],
    ["permissions", document.querySelector("[data-composer-permissions-trigger]")],
  ];
  for (const [label, element] of controls) {
    expect(element, `${label} exists`).not.toBeNull();
    expectRenderedIntersection(element!, label);
  }

  const secondOption = document.querySelectorAll<HTMLElement>('[role="option"]')[1]!;
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => {
    expect(secondOption.hasAttribute("data-highlighted")).toBe(true);
  });
  expectRenderedIntersection(secondOption, "keyboard-reached second model row");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      document.querySelector<HTMLElement>("[data-chat-provider-model-picker]")?.textContent,
    ).toContain("Sonnet 4.6");
  });

  const dynamicOption = document.querySelector<HTMLElement>(
    '[data-effort-row][aria-label^="Context Window"]',
  )!;
  await act(() => dynamicOption.scrollIntoView({ block: "nearest" }));
  expectRenderedIntersection(dynamicOption, "scrolled model option");
});

it("moves the effort shortcut target to footer speed controls when there is no effort deck", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture effort="speedOnly" />);
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]")!;
  trigger.dataset.openToEffort = "true";
  await page.getByRole("button", { name: "Choose model" }).click();

  await settledPopupElement();
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(
      document.querySelector(
        '[data-model-picker-footer] [data-segmented-row][data-checked="true"]',
      ),
    );
  });
});

it("opens permissions from the footer, applies a mode, and layers Escape", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");

  await page.getByRole("button", { name: /Permissions: Full access/ }).click();
  const supervised = page.getByRole("menuitemradio", { name: "Supervised" });
  await expect.element(supervised).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(supervised).not.toBeInTheDocument();
  await expect.element(search).toBeVisible();

  await page.getByRole("button", { name: /Permissions: Full access/ }).click();
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  await expect.element(search).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("button", { name: /Permissions: Supervised/ })).toBeVisible();
});

it("moves through segmented effort keys by keyboard, preserves provider shortcuts, and closes on Escape", async () => {
  await page.viewport(900, 800);
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "ctrl+alt+arrowright", command: "modelPicker.nextProvider" },
  ]);
  await using _screen = await render(<CompactPickerFixture keybindings={keybindings} />);
  await page.getByRole("button", { name: "Choose model" }).click();

  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("l");
  await expect.element(page.getByRole("radio", { name: "Low" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("radio", { name: "Low" }))
    .toHaveAttribute("aria-checked", "true");

  await act(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  const nextProvider = document.querySelector<HTMLElement>(
    `[data-model-picker-provider="provider-1"] button`,
  );
  expect(nextProvider).not.toBeNull();
  expect(nextProvider!.getAttribute("aria-pressed")).toBe("true");

  for (const composition of [
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Escape", isComposing: false, keyCode: 229 },
  ]) {
    await act(() => {
      search.element().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      search
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { ...composition, bubbles: true, cancelable: true }),
        );
    });
    await expect.element(search).toBeVisible();
  }

  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it.each(["system", ...BUILT_IN_THEME_IDS])(
  "keeps picker text at least 4.5:1 in %s light and dark",
  async (theme) => {
    using _theme = restoreSystemTheme();
    await page.viewport(900, 800);
    await using _screen = await render(
      <>
        <style>{"* { transition: none !important; }"}</style>
        <CompactPickerFixture speed="tier" />
      </>,
    );
    await page.getByRole("button", { name: "Choose model" }).click();
    await settledPopupElement();

    for (const appearance of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", appearance === "dark");
      applyThemePalette(theme, appearance);
      const claudeButton = document.querySelector<HTMLElement>(
        '[data-model-picker-provider="claude"] button',
      )!;
      await act(() => claudeButton.click());
      const selectedInitials = Array.from(claudeButton.querySelectorAll("span")).find(
        (element) => element.children.length === 0 && element.textContent?.trim() === "CL",
      );
      const dynamicOption = document.querySelector(
        '[data-effort-row][aria-label^="Context Window"]',
      );
      const samples: Array<[string, Element | null]> = [
        ["model name", document.querySelector('[role="option"] .text-body')],
        ["selected provider initials", selectedInitials ?? null],
        [
          "effort heading",
          document.querySelector("[data-model-picker-effort] > div:first-child span:last-child"),
        ],
        [
          "selected effort key",
          document.querySelector('[data-segmented-row][data-checked="true"]'),
        ],
        [
          "unselected effort key",
          document.querySelector('[role="radio"][data-segmented-row]:not([data-checked="true"])'),
        ],
        ["Fast key", document.querySelector("[data-fast-key]")],
        ["dynamic option", dynamicOption],
        ["dynamic option value", dynamicOption?.querySelector(".text-meta") ?? null],
        [
          "Ultracode key",
          document.querySelector("[data-model-picker-footer] [data-segmented-row]"),
        ],
        ["permissions", document.querySelector("[data-composer-permissions-trigger]")],
      ];
      const failures = samples.flatMap(([part, element]) => {
        expect(element, `${theme} ${appearance} ${part} exists`).not.toBeNull();
        const ratio = minimumTextContrast(element!);
        return ratio < 4.5 ? [`${part} ${ratio.toFixed(2)}`] : [];
      });

      const codexButton = document.querySelector<HTMLElement>(
        '[data-model-picker-provider="provider-1"] button',
      )!;
      const unselectedIcon = codexButton.querySelector("svg");
      expect(unselectedIcon, `${theme} ${appearance} enabled provider icon exists`).not.toBeNull();
      const unselectedRatio = minimumGraphicContrast(unselectedIcon!);
      if (unselectedRatio < 3) failures.push(`enabled provider icon ${unselectedRatio.toFixed(2)}`);

      await act(() => codexButton.click());
      expect(codexButton.getAttribute("aria-pressed")).toBe("true");
      const selectedIcon = codexButton.querySelector("svg");
      expect(selectedIcon, `${theme} ${appearance} selected provider icon exists`).not.toBeNull();
      const selectedRatio = minimumGraphicContrast(selectedIcon!);
      if (selectedRatio < 3) failures.push(`selected provider icon ${selectedRatio.toFixed(2)}`);
      expect(failures, `${theme} ${appearance}`).toEqual([]);
    }
  },
);

it("moves through the horizontal provider row by keyboard", async () => {
  await page.viewport(900, 800);
  await using _screen = await render(<CompactPickerFixture />);
  await page.getByRole("button", { name: "Choose model" }).click();

  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Favorites" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("button", { name: "Claude" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("button", { name: "Provider 1" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const providerOne = document.querySelector<HTMLElement>(
    '[data-model-picker-provider="provider-1"] button',
  );
  expect(providerOne?.getAttribute("aria-pressed")).toBe("true");
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();

  await userEvent.keyboard("{Tab}");
  expect(document.activeElement?.closest("[data-model-picker-sidebar]")).not.toBeNull();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();
});
