import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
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
const instanceId = ProviderInstanceId.make("claude");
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

const appModels: ReadonlyArray<AppModelOption> = models.map(({ slug, name, isCustom }) => ({
  slug,
  name,
  isCustom,
}));

const instanceEntries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("claude"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models,
    slashCommands: [],
    skills: [],
  },
]);

function Harness(props: { multipleModelsEnabled: boolean }) {
  const [open, setOpen] = useState(false);
  const selection = createModelSelection(instanceId, "opus");
  return (
    <ComposerControlsBar
      environmentId={environmentId}
      workspaceCwd={null}
      routeKind="draft"
      routeThreadRef={threadRef}
      draftId={draftId}
      selectedProvider={ProviderDriverKind.make("claude")}
      selectedInstanceId={instanceId}
      selectedModel="opus"
      selectedProviderModels={models}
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
      selectedModelForPickerWithCustomFallback="opus"
      lockedProvider={null}
      lockedContinuationGroupKey={null}
      providerInstanceEntries={instanceEntries}
      keybindings={[]}
      modelOptionsByInstance={new Map([[instanceId, appModels]])}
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
