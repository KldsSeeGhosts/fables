import { ProviderInstanceId, type ServerConfig } from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { duetProfileModel } from "./duetProfileModel";

const instanceId = ProviderInstanceId.make("antigravity_work");
const providers = [
  {
    instanceId,
    driver: "antigravity",
    displayName: "Antigravity Work",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [
      {
        slug: "gemini-3.1-pro",
        name: "Gemini 3.1 Pro",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinkingLevel",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
          ],
        },
        selectionAliases: [
          { model: "gemini-3.1-pro-low", options: [{ id: "thinkingLevel", value: "low" }] },
        ],
      },
    ],
  },
] as unknown as ServerConfig["providers"];

describe("duetProfileModel", () => {
  it("names a saved combined Antigravity id by its family and implied thinking level", () => {
    const model = duetProfileModel({ instanceId, model: "gemini-3.1-pro-low" }, providers);
    expect(model.selection).toEqual({
      instanceId,
      model: "gemini-3.1-pro",
      options: [{ id: "thinkingLevel", value: "low" }],
    });
    expect(model.provider?.instanceId).toBe(instanceId);
    expect(model.label).toBe("Gemini 3.1 Pro");
    expect(model.effort).toBe("Low");
  });

  it("keeps a persisted thinking level over the one the combined id implies", () => {
    const model = duetProfileModel(
      {
        instanceId,
        model: "gemini-3.1-pro-low",
        options: [{ id: "thinkingLevel", value: "high" }],
      },
      providers,
    );
    expect(model.selection.options).toEqual([{ id: "thinkingLevel", value: "high" }]);
    expect(model.effort).toBe("High");
  });

  it("falls back to the slug's name before the environment lists its providers", () => {
    const model = duetProfileModel({ instanceId, model: "gemini-3.1-pro-low" });
    expect(model.provider).toBeUndefined();
    expect(model.selection.model).toBe("gemini-3.1-pro-low");
    expect(model.label).toBe(formatModelSlugName("gemini-3.1-pro-low"));
    expect(model.effort).toBeNull();
  });
});
