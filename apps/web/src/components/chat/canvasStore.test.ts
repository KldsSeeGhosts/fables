import { describe, expect, it } from "vite-plus/test";
import { createChatCanvasStore, type ChatCanvasMeasurements } from "./canvasStore";

const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  composerHeight: 180,
  htmlPreviewGutter: 0,
  timelineGutter: 0,
  findBar: null,
});

describe("chat canvas model", () => {
  it("keeps state identity when a measurement repeats", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400), false);
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400), false);
    expect(store.getState()).toBe(before);
    store.getState().setMeasurements(measurements(1200), false);
    expect(store.getState().measurements.width).toBe(1200);
    expect(store.getState()).not.toBe(before);
  });
});
