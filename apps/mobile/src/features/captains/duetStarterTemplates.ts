import { msg } from "gt-react-native";

/*
 * Mirrors apps/web/src/components/captains/duetStarterTemplates.ts so both clients offer the same starts.
 * Instructions and starter prompts are sent to the agent, so they stay English; the label and role
 * are shown to the user and translate when a template is picked.
 */
export const DUET_STARTER_TEMPLATES = [
  {
    id: "lead",
    label: msg("Project lead"),
    role: msg("Project lead"),
    instructions:
      "Own the direction of these projects. Keep NOTES.md current with open loops and decisions, hand code changes to Solos, and check in with me before merging, releasing, or changing scope.",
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

const BLANK_STARTER =
  "Introduce yourself, then tell me what you can see in {projects} and how you can help.";

/** The first message a new Duet's composer holds for review; never sent automatically. */
export function duetStarterPrompt(
  templateId: DuetStarterTemplateId | null,
  projectTitles: ReadonlyArray<string>,
): string {
  const template = DUET_STARTER_TEMPLATES.find((entry) => entry.id === templateId);
  const projects =
    projectTitles.length === 0
      ? "your scratch folder"
      : projectTitles.length === 1
        ? projectTitles[0]!
        : `${projectTitles.slice(0, -1).join(", ")} and ${projectTitles.at(-1)}`;
  return (template?.starter ?? BLANK_STARTER).replace("{projects}", projects);
}
