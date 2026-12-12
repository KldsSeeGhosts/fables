import { describe, expect, it } from "vite-plus/test";

import {
  AUTOMATION_BUBBLE_HORIZONTAL_PADDING,
  ASSISTANT_ROW_HORIZONTAL_PADDING,
  threadAssistantMarkdownWidth,
  threadAutomationBubbleContentWidth,
  threadUserBubbleContentWidth,
  threadUserBubbleMaxWidth,
  threadUserBubbleShape,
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
    expect(threadAssistantMarkdownWidth(400, false)).toBe(400);
    expect(threadAssistantMarkdownWidth(20)).toBe(13);
  });

  it("keeps the old joined bubble corners outside Fables", () => {
    expect(
      threadUserBubbleShape({
        fablesRadius: null,
        attributed: false,
        groupedWithPrevious: false,
      }),
    ).toEqual({ borderRadius: 22, borderBottomEndRadius: 8 });
    expect(
      threadUserBubbleShape({
        fablesRadius: null,
        attributed: false,
        groupedWithPrevious: true,
      }),
    ).toEqual({ borderRadius: 22, borderBottomEndRadius: 8, borderTopEndRadius: 8 });
  });

  it("keeps attributed legacy bubbles round and Fables bubbles uniformly 14px", () => {
    expect(
      threadUserBubbleShape({
        fablesRadius: null,
        attributed: true,
        groupedWithPrevious: true,
      }),
    ).toEqual({ borderRadius: 22 });
    expect(
      threadUserBubbleShape({
        fablesRadius: 14,
        attributed: false,
        groupedWithPrevious: true,
      }),
    ).toEqual({ borderRadius: 14 });
  });

  it("never reports negative content widths on narrow folds", () => {
    expect(threadUserBubbleContentWidth(20)).toBe(0);
    expect(threadAutomationBubbleContentWidth(20)).toBe(0);
    expect(threadAssistantMarkdownWidth(4)).toBe(0);
  });
});
