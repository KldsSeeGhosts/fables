import type { Captain, EnvironmentId } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { duetAvatar } from "./state/captainPalette.ts";
import type { EnvironmentProject } from "./state/models.ts";

export function duetStarterTemplates(resolve: MFunctionType = mFallback) {
  return [
    {
      id: "review",
      name: "Aster",
      role: resolve(msg("Code reviewer")),
      instructions: resolve(
        msg(
          "Review changes for correctness and missing coverage. Link each finding to the relevant code and explain its impact. Ask before making edits or merging.",
        ),
      ),
      avatar: duetAvatar("prism", "cobalt"),
    },
    {
      id: "triage",
      name: "Clover",
      role: resolve(msg("Project triage")),
      instructions: resolve(
        msg(
          "Group related issues, identify what needs a decision, and suggest which work to handle first. Include a link to each issue. Ask before changing issue state.",
        ),
      ),
      avatar: duetAvatar("twin-arcs", "moss"),
    },
    {
      id: "research",
      name: "Lumen",
      role: resolve(msg("Technical researcher")),
      instructions: resolve(
        msg(
          "Investigate questions using project code, documentation, and primary sources. Cite the evidence and call out open questions.",
        ),
      ),
      avatar: duetAvatar("orbit", "plum"),
    },
  ] as const;
}

export function buildDuetFirstPrompt(
  input: {
    readonly environmentId: EnvironmentId;
    readonly captain: Pick<Captain, "name" | "role" | "scopedProjectIds">;
    readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>;
  },
  resolve: MFunctionType = mFallback,
): string {
  const { environmentId, captain, projects } = input;
  const name = captain.name.trim();
  const role = captain.role.trim();
  const greeting = role
    ? resolve(
        msg(
          "Hi {name}. Introduce yourself as my Duet. Your role is {role}. Explain how you can help.",
          { name, role },
        ),
      )
    : resolve(
        msg("Hi {name}. Introduce yourself as my Duet and explain how you can help.", { name }),
      );
  const titles = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map(({ id, title }) => [id, title.trim()]),
  );
  const scope = [...new Set(captain.scopedProjectIds)].map((id) => titles.get(id) || id);
  const scopeLine =
    scope.length === 0
      ? resolve(msg("Use the projects available to this Duet."))
      : resolve(msg("Please focus on {projects}.", { projects: scope.join(", ") }));
  return [
    greeting,
    scopeLine,
    resolve(msg("Suggest one place to start and ask me before making changes.")),
  ].join(" ");
}
