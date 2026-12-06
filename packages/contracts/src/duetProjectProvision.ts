import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { FleetProjectId } from "./fleet.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";
import { SourceControlRepositoryVisibility } from "./sourceControl.ts";

const title = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const workspaceRoot = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));

export const DuetProjectProvisionInput = Schema.Struct({
  clientRequestId: OrchestratorMcpClientRequestId,
  operation: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("use_registered"),
      projectId: ProjectId,
      linkedWorkspace: Schema.optionalKey(
        Schema.Struct({ environmentId: EnvironmentId, projectId: ProjectId }),
      ),
    }),
    Schema.Struct({ type: Schema.Literal("register_checkout"), title, workspaceRoot }),
    Schema.Struct({ type: Schema.Literal("create_local"), title, workspaceRoot }),
    Schema.Struct({
      type: Schema.Literal("create_github"),
      title,
      workspaceRoot,
      owner: TrimmedNonEmptyString.check(
        Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/),
      ),
      repository: TrimmedNonEmptyString.check(
        Schema.isPattern(/^(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9_.-]{1,100}$/i),
      ),
      visibility: SourceControlRepositoryVisibility,
    }),
  ]),
});
export type DuetProjectProvisionInput = typeof DuetProjectProvisionInput.Type;

export const DuetProjectProvisionResult = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot,
  repositoryUrl: Schema.optionalKey(TrimmedNonEmptyString),
  linkedWorkspace: Schema.optionalKey(
    Schema.Struct({
      environmentId: EnvironmentId,
      projectId: ProjectId,
      fleetProjectId: FleetProjectId,
    }),
  ),
});
export type DuetProjectProvisionResult = typeof DuetProjectProvisionResult.Type;
