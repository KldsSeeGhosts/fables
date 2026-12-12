import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { createModelSelection } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { DraftId } from "../../composerDraftStore";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import type { AppModelOption } from "../../modelSelection";
import { ComposerControlsBar } from "./ComposerControlsBar";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";

const environmentId = EnvironmentId.make("test-env");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const draftId = DraftId.make("draft");

const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "opus",
    name: "Claude Opus 4.7",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function astraLikeCapabilities(includeContextWindow = false) {
  const optionDescriptors: ProviderOptionDescriptor[] = [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      currentValue: "medium",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      currentValue: "default",
      options: [
        { id: "default", label: "Standard" },
        { id: "priority", label: "Fast" },
      ],
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      currentValue: "standard",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
    },
  ];
  if (includeContextWindow) {
    optionDescriptors.push({
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      currentValue: "200k",
      options: [
        { id: "200k", label: "200K" },
        { id: "1m", label: "1M" },
      ],
    });
  }
  return createModelCapabilities({ optionDescriptors });
}

function astraLikeModel(
  slug: string,
  name: string,
  includeContextWindow = false,
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: astraLikeCapabilities(includeContextWindow),
  };
}

const astraLikeModels: ReadonlyArray<ServerProviderModel> = [
  astraLikeModel("gpt-6-astra", "GPT-6 Astra"),
  astraLikeModel("gpt-6-astra-context", "GPT-6 Astra Context", true),
];

function Harness(props: {
  multipleModelsEnabled: boolean;
  provider?: ProviderDriverKind;
  models?: ReadonlyArray<ServerProviderModel>;
  model?: string;
}) {
  const [open, setOpen] = useState(false);
  const provider = props.provider ?? ProviderDriverKind.make("claude");
  const harnessInstanceId = ProviderInstanceId.make(provider);
  const harnessModels = props.models ?? models;
  const selectedModel = props.model ?? "opus";
  const harnessAppModels: ReadonlyArray<AppModelOption> = harnessModels.map(
    ({ slug, name, isCustom }) => ({
      slug,
      name,
      isCustom,
    }),
  );
  const harnessInstanceEntries = deriveProviderInstanceEntries([
    {
      instanceId: harnessInstanceId,
      driver: provider,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: harnessModels,
      slashCommands: [],
      skills: [],
    },
  ]);
  const selection = createModelSelection(harnessInstanceId, selectedModel);
  return (
    <ComposerControlsBar
      environmentId={environmentId}
      workspaceCwd={null}
      routeKind="draft"
      routeThreadRef={threadRef}
      draftId={draftId}
      selectedProvider={provider}
      selectedInstanceId={harnessInstanceId}
      selectedModel={selectedModel}
      selectedProviderModels={harnessModels}
      composerModelOptions={null}
      reportedModelSelection={null}
      promptUltrathink="none"
      onPromptEdit={() => {}}
      effortDisplay="label"
      compatibleRuntimeMode="full-access"
      defaultRuntimeMode="approval-required"
      compatibleRuntimeModeOptions={runtimeModeOptions.map((mode) =>
        resolveRuntimeModeOption(mode),
      )}
      handleRuntimeModeChange={() => {}}
      restingHiddenBlockCount={0}
      iconOnlyBlockCount={0}
      traitsIconOnly={false}
      pickerIconOnly={false}
      showProviderUnavailable={false}
      providerSetupInstanceId={undefined}
      onOpenProviderSetup={() => {}}
      onAddProvider={undefined}
      providerCatalogPending={false}
      isSendBusy={false}
      multipleModelsEnabled={props.multipleModelsEnabled}
      multipleModelSelections={null}
      onMultipleModelSelectionsChange={() => {}}
      selectedModelSelection={selection}
      onProviderModelSelect={() => {}}
      activeThreadModelSelection={null}
      selectedModelForPickerWithCustomFallback={selectedModel}
      lockedProvider={null}
      lockedContinuationGroupKey={null}
      providerInstanceEntries={harnessInstanceEntries}
      keybindings={[]}
      modelOptionsByInstance={new Map([[harnessInstanceId, harnessAppModels]])}
      terminalOpen={false}
      modelPickerOpen={open}
      onModelPickerOpenChange={setOpen}
      modelPickerIconClassName={undefined}
      getModelDisabledReason={() => null}
    />
  );
}

it("integrates reasoning into the single-model composer picker trigger and compact popup", async () => {
  await using screen = await render(<Harness multipleModelsEnabled={false} />);
  const trigger = screen.getByRole("button", { name: /Claude Opus/ });
  expect(trigger.element().dataset.composerShortcut).toContain("composer.effort");
  expect(trigger.element().dataset.composerShortcut).not.toContain("composer.mode");
  expect(document.querySelectorAll('[data-composer-shortcut~="composer.mode"]')).toHaveLength(1);
  expect(trigger.element().textContent).toContain("Medium");
  await expect.element(screen.getByRole("button", { name: /Reasoning:/ })).not.toBeInTheDocument();

  await trigger.click();
  const toolbar = document.querySelector<HTMLElement>('[data-model-picker-sidebar="true"]');
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(toolbar?.dataset.layout).toBe("horizontal");
  await expect.element(page.getByRole("radiogroup", { name: "Effort" })).toBeVisible();
  const footer = document.querySelector<HTMLElement>("[data-model-picker-footer]");
  expect(footer?.querySelector("[data-composer-permissions-trigger]")).not.toBeNull();
});

it("keeps the separate reasoning control and vertical picker in multi-model mode", async () => {
  await using screen = await render(<Harness multipleModelsEnabled={true} />);
  await expect.element(screen.getByRole("button", { name: /Reasoning: Medium/ })).toBeVisible();

  await screen.getByRole("button", { name: /Claude Opus/ }).click();
  const toolbar = document.querySelector<HTMLElement>('[data-model-picker-sidebar="true"]');
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(toolbar?.dataset.layout).toBe("vertical");
  expect(document.querySelector("[data-model-picker-footer]")).toBeNull();
});

it("collapses the options-only column unless another editable option remains", async () => {
  await page.viewport(900, 800);
  await using screen = await render(
    <Harness
      multipleModelsEnabled={true}
      provider={ProviderDriverKind.make("codex")}
      models={astraLikeModels}
      model="gpt-6-astra"
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Reasoning: Medium/ })).toBeVisible();

  await screen.getByRole("button", { name: /GPT-6 Astra/ }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(document.querySelector("[data-model-picker-effort]")).toBeNull();
  const collapsedPopup = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
  expect(collapsedPopup?.offsetWidth).toBeLessThan(400);
  await expect.element(page.getByRole("button", { name: /Cyber Access/ })).not.toBeInTheDocument();

  await screen.rerender(
    <Harness
      multipleModelsEnabled={true}
      provider={ProviderDriverKind.make("codex")}
      models={astraLikeModels}
      model="gpt-6-astra-context"
    />,
  );
  const column = document.querySelector<HTMLElement>("[data-model-picker-effort]");
  expect(column).not.toBeNull();
  expect(column?.textContent).not.toContain("Cyber Access");
  await expect.element(page.getByRole("button", { name: "Context Window: 200K" })).toBeVisible();
});
