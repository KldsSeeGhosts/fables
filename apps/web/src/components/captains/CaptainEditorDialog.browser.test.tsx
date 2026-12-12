import { CaptainId, EnvironmentId, ThreadId, type Captain } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock(import("@effect/atom-react"), async (importOriginal) => ({
  ...(await importOriginal()),
  // Grants every permission; an empty config falls back to the default server settings.
  useAtomValue: (() => ({})) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: (() => ({ connection: { phase: "connected" } })) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProjects: (() => []) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => state.create) as never,
}));
vi.mock(import("../../providerInstances"), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveProjectDefaultProviderModelSelection: (() => ({
    instanceId: "codex",
    model: "gpt-5",
  })) as never,
}));

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { CaptainEditorDialog } from "./CaptainEditorDialog";

const environmentId = EnvironmentId.make("environment");
const created = {
  id: CaptainId.make("atlas"),
  primaryThreadId: ThreadId.make("captain:atlas:0"),
  earlierThreadIds: [],
  name: "Atlas",
  role: "Code reviewer",
  instructions: "",
  avatar: { preset: "compass", color: "violet" },
  scopedProjectIds: [],
  reportPolicy: "react",
  coordinatorOnly: true,
  kind: "duet",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  archivedAt: null,
} satisfies Captain;

it("hits a nested environment picker without dismissing the editor", async () => {
  const onClose = vi.fn();
  await using _screen = await render(
    <CaptainEditorDialog
      destination={{ id: environmentId, label: "Studio" }}
      destinations={[
        { id: environmentId, label: "Studio" },
        { id: EnvironmentId.make("environment-laptop"), label: "Laptop" },
      ]}
      onClose={onClose}
      onSave={() => {}}
    />,
  );
  const dialog = page.getByRole("dialog", { name: "New Duet" });
  await expect.element(dialog).toBeVisible();
  const trigger = dialog.getByLabelText("Environment");
  await userEvent.click(trigger);
  const laptop = page.getByRole("option", { name: "Laptop" });
  await expect.element(laptop).toBeVisible();
  await userEvent.click(laptop);
  await expect.element(dialog).toBeVisible();
  expect(trigger.element().textContent).toContain("Laptop");
  expect(onClose).not.toHaveBeenCalled();
  await expect.element(laptop).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it("creates a Duet from a template and leaves its first message in the composer unsent", async () => {
  state.create.mockReset().mockResolvedValue({ _tag: "Success", value: created });
  const onSave = vi.fn();
  await using _screen = await render(
    <CaptainEditorDialog
      destination={{ id: environmentId, label: "Studio" }}
      onClose={() => {}}
      onSave={onSave}
    />,
  );

  const dialog = page.getByRole("dialog", { name: "New Duet" });
  await expect.element(dialog.getByText("Where it works")).toBeVisible();
  await expect.element(dialog.getByText("Run on: Studio")).toBeVisible();
  await userEvent.fill(dialog.getByRole("textbox", { name: "Name" }), "Atlas");
  await dialog.getByRole("button", { name: "Reviewer" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog.getByRole("textbox", { name: /^Role/ })).toHaveValue("Code reviewer");
  expect(
    (dialog.getByRole("textbox", { name: "Instructions" }).element() as HTMLTextAreaElement).value,
  ).toContain("Review changes for correctness");

  const inlineEdits = dialog.getByRole("switch", { name: "Allow small edits" });
  const delegate = dialog.getByRole("switch", { name: "Delegate the work" });
  await expect.element(inlineEdits).not.toBeChecked();
  await userEvent.click(inlineEdits);
  await userEvent.click(delegate);
  await expect.element(inlineEdits).not.toBeInTheDocument();
  await userEvent.click(delegate);
  await expect.element(inlineEdits).toBeChecked();
  await userEvent.click(dialog.getByRole("button", { name: "Create Duet" }));

  expect(state.create).toHaveBeenCalledOnce();
  expect(state.create.mock.calls[0]![0].input).toMatchObject({
    name: "Atlas",
    role: "Code reviewer",
    kind: "duet",
    coordinatorOnly: true,
    inlineEditsEnabled: true,
  });
  expect(onSave).toHaveBeenCalledWith(environmentId, created);
  expect(
    useComposerDraftStore
      .getState()
      .getComposerDraft({ environmentId, threadId: created.primaryThreadId })?.prompt,
  ).toBe("Look at the most recent changes in your scratch folder and tell me what you would flag.");
});
