import { describe, expect, it } from "vite-plus/test";

import { duetStarterPrompt } from "./duetStarterTemplates";

describe("duetStarterPrompt", () => {
  it("names the scoped projects in the template's first message", () => {
    expect(duetStarterPrompt("reviewer", ["fables"])).toBe(
      "Look at the most recent changes in fables and tell me what you would flag.",
    );
    expect(duetStarterPrompt("lead", ["web", "mobile", "server"])).toContain(
      "Get familiar with web, mobile and server.",
    );
  });

  it("falls back to an introduction and the scratch folder", () => {
    expect(duetStarterPrompt(null, [])).toBe(
      "Introduce yourself, then tell me what you can see in your scratch folder and how you can help.",
    );
  });
});
