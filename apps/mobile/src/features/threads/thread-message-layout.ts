/** Horizontal padding inside an ordinary user bubble (`px-[15px]`). */
export const USER_BUBBLE_HORIZONTAL_PADDING = 15;

/** Automation rows still use the app's `px-3.5` spacing, which is 12.25 at the mobile 14dp rem. */
export const AUTOMATION_BUBBLE_HORIZONTAL_PADDING = 3.5 * 3.5;

/** The unboxed assistant row's small horizontal inset (`px-1` at the mobile 14dp rem). */
export const ASSISTANT_ROW_HORIZONTAL_PADDING = 3.5;

export function threadUserBubbleMaxWidth(contentWidth: number): number {
  return contentWidth * 0.85;
}

export function threadUserBubbleContentWidth(bubbleMaxWidth: number): number {
  return Math.max(0, bubbleMaxWidth - USER_BUBBLE_HORIZONTAL_PADDING * 2);
}

export function threadAutomationBubbleContentWidth(bubbleMaxWidth: number): number {
  return Math.max(0, bubbleMaxWidth - AUTOMATION_BUBBLE_HORIZONTAL_PADDING * 2);
}

export function threadAssistantMarkdownWidth(contentWidth: number, rowInset = true): number {
  const inset = rowInset ? ASSISTANT_ROW_HORIZONTAL_PADDING : 0;
  return Math.max(0, contentWidth - inset * 2);
}

export interface ThreadUserBubbleShape {
  readonly borderRadius: number;
  readonly borderBottomEndRadius?: number;
  readonly borderTopEndRadius?: number;
}

/** Fables uses one approved radius; other themes keep their joined-message corners. */
export function threadUserBubbleShape(options: {
  readonly fablesRadius: number | null;
  readonly attributed: boolean;
  readonly groupedWithPrevious: boolean;
}): ThreadUserBubbleShape {
  if (options.fablesRadius !== null || options.attributed) {
    return { borderRadius: options.fablesRadius ?? 22 };
  }
  return {
    borderRadius: 22,
    borderBottomEndRadius: 8,
    ...(options.groupedWithPrevious ? { borderTopEndRadius: 8 } : null),
  };
}
