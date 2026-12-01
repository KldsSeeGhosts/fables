import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import type { EnvironmentProject } from "./state/models.ts";

/*
 * Instructions and starter prompts are sent to the agent, so they stay English; the label and role
 * are shown to the user and translate when a template is picked.
 */
const DUET_STARTER_TEMPLATES = [
  {
    id: "lead",
    label: msg("Project lead"),
    role: msg("Project lead"),
    instructions:
      "Own the direction of these projects. Keep NOTES.md current with open loops and decisions, follow this Duet's worktree and delegation rules, and check in with me before merging, releasing, or changing scope.",
    starter:
      "Get familiar with {projects}. Summarize where things stand, what is open, and what you would tackle first.",
  },
  {
    id: "reviewer",
    label: msg("Reviewer"),
    role: msg("Code reviewer"),
    instructions:
      "Review changes for correctness, security, and performance. Cite files and lines, separate blocking problems from suggestions, and never push changes yourself.",
    starter: "Look at the most recent changes in {projects} and tell me what you would flag.",
  },
  {
    id: "release",
    label: msg("Release manager"),
    role: msg("Release manager"),
    instructions:
      "Track what is ready to ship. Run focused checks before a release, record what shipped in DIGEST.md, and ask me before publishing anything.",
    starter:
      "What has changed in {projects} since the last release, and what would block shipping today?",
  },
  {
    id: "researcher",
    label: msg("Researcher"),
    role: msg("Researcher"),
    instructions:
      "Investigate questions thoroughly. Cite sources and files, separate facts from guesses, and keep findings in NOTES.md so they carry into later conversations.",
    starter:
      "Tell me what you can see in {projects} and suggest three questions worth investigating.",
  },
] as const;

export type DuetStarterTemplateId = (typeof DUET_STARTER_TEMPLATES)[number]["id"];

export function duetStarterTemplates(resolve: MFunctionType = mFallback) {
  return DUET_STARTER_TEMPLATES.map(({ id, label, role, instructions }) => ({
    id,
    label: resolve(label),
    role: resolve(role),
    instructions,
  }));
}

const BLANK_STARTER =
  "Introduce yourself, then tell me what you can see in {projects} and how you can help.";

export function buildDuetFirstPrompt({
  environmentId,
  captain,
  projects,
  templateId,
}: {
  readonly environmentId: EnvironmentId;
  readonly captain: Pick<Captain, "scopedProjectIds">;
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>;
  readonly templateId: DuetStarterTemplateId | null;
}): string {
  const template = DUET_STARTER_TEMPLATES.find(({ id }) => id === templateId);
  const titles = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map(({ id, title }) => [id, title.trim()]),
  );
  const scope = [...new Set(captain.scopedProjectIds)]
    .map((id) => titles.get(id))
    .filter((title): title is string => Boolean(title));
  const projectNames =
    captain.scopedProjectIds.length === 0
      ? "your scratch folder"
      : scope.length === 0
        ? "your scoped projects"
        : scope.length === 1
          ? scope[0]!
          : `${scope.slice(0, -1).join(", ")} and ${scope.at(-1)}`;
  return (template?.starter ?? BLANK_STARTER).replace("{projects}", () => projectNames);
}
