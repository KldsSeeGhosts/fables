import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Pressable: (props: { children: ReactNode; accessibilityLabel: string }) => (
    <button type="button" aria-label={props.accessibilityLabel}>
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1 }),
}));
// The native menu renders its actions as buttons that fire its press handler.
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    children: ReactNode;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {props.children}
      {props.actions.map((action) => (
        <button
          key={action.id}
          type="button"
          data-menu-action={action.id}
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));

import { ComposerAttachmentButton } from "./ComposerAttachmentButton";
import type { ComposerMediaSource } from "../../lib/composerImages";

async function mount(props: Partial<Parameters<typeof ComposerAttachmentButton>[0]>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <ComposerAttachmentButton
        supportsFiles
        onPickMedia={async () => {}}
        onPickFiles={async () => {}}
        {...props}
      />,
    ),
  );
  return {
    actions: () =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-menu-action]")).map(
        (element) => element.textContent,
      ),
    press: (title: string) =>
      act(() =>
        Array.from(container.querySelectorAll<HTMLElement>("[data-menu-action]"))
          .find((element) => element.textContent === title)!
          .click(),
      ),
    async [Symbol.asyncDispose]() {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

it("lets a Duet's compact composer reach model and access settings from +", async () => {
  const onOpenControls = vi.fn();
  const onSideChat = vi.fn();
  await using view = await mount({ onOpenControls, onSideChat, onStartFresh: vi.fn() });
  expect(view.actions()).toEqual([
    "Take Photo",
    "Photo Library",
    "Choose Files",
    "Side chat",
    "Start fresh",
    "Model and access",
  ]);
  await view.press("Model and access");
  expect(onOpenControls).toHaveBeenCalledOnce();
  expect(onSideChat).not.toHaveBeenCalled();
});

it("keeps a standard composer's + to attachments", async () => {
  await using view = await mount({});
  expect(view.actions()).toEqual(["Take Photo", "Photo Library", "Choose Files"]);
});

it("routes camera and library picks to their media sources", async () => {
  const onPickMedia = vi.fn(async (_source: ComposerMediaSource) => {});
  await using view = await mount({ onPickMedia });
  await view.press("Take Photo");
  expect(onPickMedia).toHaveBeenNthCalledWith(1, "camera");
  await view.press("Photo Library");
  expect(onPickMedia).toHaveBeenNthCalledWith(2, "library");
});
