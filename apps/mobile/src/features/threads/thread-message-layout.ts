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

export function threadAssistantMarkdownWidth(contentWidth: number): number {
  return Math.max(0, contentWidth - ASSISTANT_ROW_HORIZONTAL_PADDING * 2);
}
