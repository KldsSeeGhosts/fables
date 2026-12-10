import { createContext, useContext } from "react";
import type { resolveChatCanvasLayout } from "./chatCanvasLayout";

export const ChatCanvasContext = createContext<{
  container: { width: number; height: number };
  lane: { padding: number; minChatWidth: number };
  layout: ReturnType<typeof resolveChatCanvasLayout>;
  previewKey: string | null;
} | null>(null);

export const useChatCanvas = () => useContext(ChatCanvasContext);

/** Separate from the layout so canvas resizes do not re-render the timeline. */
export const ChatCanvasTimelineContext = createContext<
  ((element: HTMLElement | null) => void) | null
>(null);

export const useRegisterChatCanvasTimeline = () => useContext(ChatCanvasTimelineContext);
