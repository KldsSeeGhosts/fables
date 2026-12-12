import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useComposerCamera } from "./ComposerCamera";

const ATTACHMENT_MENU_ACTIONS: MenuAction[] = [
  { id: "camera", title: msg("Take Photo"), image: "camera" },
  { id: "photos", title: msg("Photo Library"), image: "photo" },
  { id: "files", title: msg("Choose Files"), image: "folder" },
];

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly duetLayout?: boolean | undefined;
  readonly supportsFiles?: boolean;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  readonly onSideChat?: (() => void) | undefined;
  readonly onStartFresh?: (() => void) | undefined;
  /** Opens the model and access settings a Duet's compact composer leaves out of its row. */
  readonly onOpenControls?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { camera, takePhoto } = useComposerCamera();
  const { onSideChat, onStartFresh, onOpenControls } = props;
  const hasConversationActions =
    onSideChat !== undefined || onStartFresh !== undefined || onOpenControls !== undefined;
  const label = hasConversationActions
    ? gt`Attachments and conversation actions`
    : props.children
      ? gt`Add image`
      : gt`Add attachment`;
  const items = ATTACHMENT_MENU_ACTIONS.filter(
    ({ id }) => (props.supportsFiles && props.onPickFiles) || id !== "files",
  ).map((action) => ({ ...action, title: m(action.title) }));
  if (onSideChat !== undefined) {
    items.push({ id: "side-chat", title: gt`Side chat`, image: "bubble.left.and.bubble.right" });
  }
  if (onStartFresh !== undefined) {
    items.push({ id: "start-fresh", title: gt`Start fresh`, image: "arrow.counterclockwise" });
  }
  if (onOpenControls !== undefined) {
    items.push({ id: "controls", title: gt`Model and access`, image: "slider.horizontal.3" });
  }
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.duetLayout ? 18 : props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  return (
    <>
      {camera}
      {props.disabled ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={items}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ takePhoto });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            } else if (nativeEvent.event === "side-chat") {
              onSideChat?.();
            } else if (nativeEvent.event === "start-fresh") {
              onStartFresh?.();
            } else if (nativeEvent.event === "controls") {
              onOpenControls?.();
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
