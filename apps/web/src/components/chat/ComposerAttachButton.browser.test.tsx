import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerAttachButton } from "./ComposerAttachmentStrip";

it("opens the Files and Folder menu with a mouse click and picks a folder", async () => {
  const onOpenPicker = vi.fn();
  const onPickFolder = vi.fn();
  await using _screen = await render(
    <ComposerAttachButton onOpenPicker={onOpenPicker} onPickFolder={onPickFolder} />,
  );

  await userEvent.click(page.getByRole("button", { name: "Attach files or a folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Folder…" }));

  expect(onPickFolder).toHaveBeenCalledOnce();
  expect(onOpenPicker).not.toHaveBeenCalled();
});

it("offers Side chat and Start fresh next to attachments in a Duet's plus menu", async () => {
  const onOpenPicker = vi.fn();
  const sideChat = vi.fn();
  const startFresh = vi.fn();
  await using _screen = await render(
    <ComposerAttachButton
      onOpenPicker={onOpenPicker}
      conversationActions={{
        sideChat: { disabledReason: null, onSelect: sideChat },
        startFresh: { onSelect: startFresh },
      }}
    />,
  );
  const trigger = page.getByRole("button", { name: "Attachments and conversation actions" });

  await userEvent.click(trigger);
  await expect.element(page.getByRole("menuitem", { name: /^Files/ })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: /^Side chat/ }));
  expect(sideChat).toHaveBeenCalledOnce();

  await userEvent.click(trigger);
  await userEvent.click(page.getByRole("menuitem", { name: /^Start fresh/ }));
  expect(startFresh).toHaveBeenCalledOnce();
  expect(onOpenPicker).not.toHaveBeenCalled();
});

it("explains why Side chat is unavailable instead of running it", async () => {
  const sideChat = vi.fn();
  await using _screen = await render(
    <ComposerAttachButton
      conversationActions={{ sideChat: { disabledReason: "Busy elsewhere", onSelect: sideChat } }}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Attachments and conversation actions" }));
  const item = page.getByRole("menuitem", { name: /^Side chat/ });
  await expect.element(item).toHaveAttribute("aria-disabled", "true");
  expect(item.element().textContent).toContain("Busy elsewhere");
  await expect.element(page.getByRole("menuitem", { name: /^Files/ })).not.toBeInTheDocument();
});
