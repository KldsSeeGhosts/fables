import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { buildDuetFirstPrompt, duetStarterTemplates } from "./duetOnboarding.ts";

it("supplies the four editable onboarding templates", () => {
  expect(duetStarterTemplates().map(({ label }) => label)).toEqual([
    "Project lead",
    "Reviewer",
    "Release manager",
    "Researcher",
  ]);
});

it("drafts the template's first prompt from the created Duet's own scope", () => {
  const environmentId = EnvironmentId.make("home");
  const projectId = ProjectId.make("app");
  const input = {
    environmentId,
    captain: { scopedProjectIds: [projectId, projectId, ProjectId.make("unloaded")] },
    projects: [
      { environmentId: EnvironmentId.make("remote"), id: projectId, title: "Remote project" },
      { environmentId, id: projectId, title: "Fables $&" },
    ],
    templateId: "reviewer",
  } as const;
  expect(buildDuetFirstPrompt(input)).toBe(
    "Look at the most recent changes in Fables $& and tell me what you would flag.",
  );
  expect(buildDuetFirstPrompt({ ...input, projects: [] })).toContain("your scoped projects");
  expect(
    buildDuetFirstPrompt({
      ...input,
      captain: { scopedProjectIds: [] },
      templateId: null,
    }),
  ).toBe(
    "Introduce yourself, then tell me what you can see in your scratch folder and how you can help.",
  );
});
