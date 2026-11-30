import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { buildDuetFirstPrompt, duetStarterTemplates } from "./duetOnboarding.ts";
import { captainEmblemOf, captainPaletteOf } from "./state/captainPalette.ts";

it("supplies editable profiles using the Duet creature picker", () => {
  expect(
    duetStarterTemplates().map(({ avatar }) => [captainEmblemOf(avatar), captainPaletteOf(avatar)]),
  ).toEqual([
    ["prism", "cobalt"],
    ["twin-arcs", "moss"],
    ["orbit", "plum"],
  ]);
});

it("drafts the first prompt from the created Duet's scope in its own environment", () => {
  const environmentId = EnvironmentId.make("home");
  const projectId = ProjectId.make("app");
  const unknownProjectId = ProjectId.make("unloaded");
  const input = {
    environmentId,
    captain: {
      name: "My Duet",
      role: "Release reviewer",
      scopedProjectIds: [projectId, unknownProjectId],
    },
    projects: [
      { environmentId, id: projectId, title: "Fables" },
      { environmentId: EnvironmentId.make("remote"), id: projectId, title: "Remote project" },
    ],
  };
  const draft = buildDuetFirstPrompt(input);
  expect(draft).toContain("Hi My Duet.");
  expect(draft).toContain("Release reviewer");
  expect(draft).toContain("Fables, unloaded");
  expect(draft).not.toContain("Remote project");
  expect(
    buildDuetFirstPrompt({
      ...input,
      captain: { ...input.captain, role: " ", scopedProjectIds: [] },
    }),
  ).toContain("Use the projects available to this Duet.");
});
