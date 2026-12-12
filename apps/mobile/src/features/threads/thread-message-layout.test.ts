import { describe, expect, it } from "vite-plus/test";

import {
  AUTOMATION_BUBBLE_HORIZONTAL_PADDING,
  ASSISTANT_ROW_HORIZONTAL_PADDING,
  threadAssistantMarkdownWidth,
  threadAutomationBubbleContentWidth,
  threadUserBubbleContentWidth,
  threadUserBubbleMaxWidth,
  USER_BUBBLE_HORIZONTAL_PADDING,
} from "./thread-message-layout";

describe("thread message layout", () => {
  it("keeps user bubbles at 85% of the conversation width", () => {
    expect(threadUserBubbleMaxWidth(400)).toBe(340);
    expect(threadUserBubbleMaxWidth(358)).toBeCloseTo(304.3);
  });

  it("sizes user markdown with the bubble's real 15px horizontal padding", () => {
    expect(USER_BUBBLE_HORIZONTAL_PADDING).toBe(15);
    expect(threadUserBubbleContentWidth(340)).toBe(310);
  });

  it("keeps automation markdown aligned with its 3.5-unit row padding", () => {
    expect(AUTOMATION_BUBBLE_HORIZONTAL_PADDING).toBeCloseTo(12.25);
    expect(threadAutomationBubbleContentWidth(340)).toBeCloseTo(315.5);
  });

  it("keeps assistant markdown at the unboxed row width, not the old padded bubble width", () => {
    expect(ASSISTANT_ROW_HORIZONTAL_PADDING).toBe(3.5);
    expect(threadAssistantMarkdownWidth(400)).toBe(393);
    expect(threadAssistantMarkdownWidth(20)).toBe(13);
  });

  it("never reports negative content widths on narrow folds", () => {
    expect(threadUserBubbleContentWidth(20)).toBe(0);
    expect(threadAutomationBubbleContentWidth(20)).toBe(0);
    expect(threadAssistantMarkdownWidth(4)).toBe(0);
  });
});
