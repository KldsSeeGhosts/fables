import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "./auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ExecutionEnvironmentPlatform } from "./environment.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** Stable logical project identity shared by explicit replicas across environments. */
export const FleetProjectId = TrimmedNonEmptyString.pipe(Schema.brand("FleetProjectId"));
export type FleetProjectId = typeof FleetProjectId.Type;

export const FleetProjectOwnerRef = Schema.Struct({
  environmentId: EnvironmentId,
  captainId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type FleetProjectOwnerRef = typeof FleetProjectOwnerRef.Type;

const FleetProjectReplicaRef = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});

export const FleetProjectOwnershipTransfer = Schema.Struct({
  from: Schema.NullOr(FleetProjectOwnerRef),
  to: Schema.NullOr(FleetProjectOwnerRef),
  reviewer: Schema.NullOr(FleetProjectOwnerRef),
  revision: NonNegativeInt,
  transferredAt: IsoDateTime,
});
export type FleetProjectOwnershipTransfer = typeof FleetProjectOwnershipTransfer.Type;

/** The ownership claim one environment persists for one local project replica. */
export const FleetProjectOwnership = Schema.Struct({
  projectId: ProjectId,
  fleetProjectId: FleetProjectId,
  replicaOf: Schema.NullOr(FleetProjectReplicaRef),
  owner: Schema.NullOr(FleetProjectOwnerRef),
  revision: NonNegativeInt,
  updatedAt: IsoDateTime,
  transfer: Schema.NullOr(FleetProjectOwnershipTransfer),
});
export type FleetProjectOwnership = typeof FleetProjectOwnership.Type;

export const FleetProjectRecord = Schema.Struct({
  ...FleetProjectOwnership.fields,
  title: Schema.String,
  workspaceRoot: Schema.String,
  /** Exact repository remote identity. Fork/upstream grouping is evidence only, never identity. */
  repositoryKey: Schema.NullOr(Schema.String),
  /** Repository-relative monorepo scope, or null at the repository root/outside Git. */
  scopePath: Schema.NullOr(Schema.String),
  candidateCaptainIds: Schema.Array(Schema.String),
  /** Remote availability is determined by the client or by an authenticated peer request. */
  ownerStatus: Schema.Literals([
    "active",
    "unavailable",
    "remote",
    "unassigned",
    "conflict",
    "replica",
  ]),
});
export type FleetProjectRecord = typeof FleetProjectRecord.Type;

export const FleetProviderModelCapability = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
});
export type FleetProviderModelCapability = typeof FleetProviderModelCapability.Type;

export const FleetProviderCapability = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  models: Schema.Array(FleetProviderModelCapability),
  canRunChildTask: Schema.Boolean,
  constraints: Schema.Array(Schema.String),
});
export type FleetProviderCapability = typeof FleetProviderCapability.Type;

/** Capabilities verified by reading the environment itself, never inferred from a route or name. */
export const FleetExecutionCapabilities = Schema.Struct({
  platform: ExecutionEnvironmentPlatform,
  access: Schema.Union([Schema.Literal("local"), AuthMcpClientAccess]),
  providers: Schema.Array(FleetProviderCapability),
  iosSimulatorSdk: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(
    Schema.Struct({
      projectId: ProjectId,
      fleetProjectId: FleetProjectId,
      baseRevision: Schema.NullOr(Schema.String),
    }),
  ),
  /** Null when the environment reports no execution budget. */
  concurrencyBudget: Schema.NullOr(NonNegativeInt),
  observedAt: IsoDateTime,
});
export type FleetExecutionCapabilities = typeof FleetExecutionCapabilities.Type;

export const FleetEnvironmentCapabilities = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  capabilities: FleetExecutionCapabilities,
});
export type FleetEnvironmentCapabilities = typeof FleetEnvironmentCapabilities.Type;

const fleetProjectChangeFields = {
  projectId: ProjectId,
  expectedRevision: NonNegativeInt,
};
export const FleetProjectOwnershipInput = Schema.Union([
  Schema.TaggedStruct("assign", {
    ...fleetProjectChangeFields,
    owner: Schema.NullOr(FleetProjectOwnerRef),
  }),
  Schema.TaggedStruct("replica", {
    ...fleetProjectChangeFields,
    replicaOf: Schema.NullOr(FleetProjectReplicaRef),
  }),
]);
export type FleetProjectOwnershipInput = typeof FleetProjectOwnershipInput.Type;

export const FleetProjectCapabilityRequirement = Schema.Struct({
  os: Schema.optional(ExecutionEnvironmentPlatform.fields.os),
  arch: Schema.optional(ExecutionEnvironmentPlatform.fields.arch),
  machine: Schema.optional(ExecutionEnvironmentPlatform.fields.machine),
  wsl: Schema.optional(Schema.Boolean),
  iosSimulatorSdk: Schema.optionalKey(Schema.Literal(true)),
  baseRevision: Schema.optionalKey(TrimmedNonEmptyString),
  minimumAccess: Schema.optionalKey(AuthMcpClientAccess),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  model: Schema.optional(TrimmedNonEmptyString),
  fleetProjectId: Schema.optional(FleetProjectId),
});
export type FleetProjectCapabilityRequirement = typeof FleetProjectCapabilityRequirement.Type;

export const FleetCapabilityCheck = Schema.Struct({
  ok: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
});
export type FleetCapabilityCheck = typeof FleetCapabilityCheck.Type;

export const fleetProjectIdForProject = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
): FleetProjectId => FleetProjectId.make(JSON.stringify([environmentId, projectId]));
