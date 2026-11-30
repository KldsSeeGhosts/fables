import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  GitRefName,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const AssignmentText = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const AssignmentCommit = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
);
const AssignmentEvidenceRef = Schema.Struct({
  kind: Schema.Literals(["commit", "diff", "artifact"]),
  id: AssignmentText,
});
const AssignmentEvidence = Schema.Struct({
  ...AssignmentEvidenceRef.fields,
  // Uncaptured references are display-only. Their locator is never read from disk or fetched.
  content: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(131_072))),
});
export const AssignmentSource = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: Schema.optionalKey(ProjectId),
  repositoryKey: Schema.optionalKey(Schema.NullOr(AssignmentText)),
  workspacePath: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.NullOr(GitRefName)),
  baseCommit: Schema.optionalKey(Schema.NullOr(AssignmentCommit)),
});
export const AssignmentVerification = Schema.Struct({
  requirement: AssignmentText,
  outcome: Schema.Literals(["verified", "failed", "unverified"]),
  detail: Schema.optionalKey(AssignmentText),
});
export const AssignmentReviewer = Schema.Struct({
  kind: Schema.Literals(["user", "captain", "agent"]),
  id: AssignmentText,
  environmentId: Schema.optionalKey(EnvironmentId),
});
export const AssignmentResult = Schema.Struct({
  source: Schema.optionalKey(AssignmentSource),
  verification: Schema.optionalKey(
    Schema.Array(AssignmentVerification).check(Schema.isMaxLength(20)),
  ),
  evidence: Schema.Array(AssignmentEvidence).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  tests: Schema.Array(
    Schema.Struct({
      command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      outcome: Schema.Literals(["passed", "failed", "not_run"]),
    }),
  ).check(Schema.isMaxLength(20)),
  limitations: Schema.Array(AssignmentText).check(Schema.isMaxLength(12)),
  push: Schema.Literals(["not_attempted", "succeeded", "failed", "unknown"]),
});
export const AssignmentReview = Schema.Literals([
  "approved",
  "changes_requested",
  "reopened",
  "discarded",
]);

// Peer completion carries references only. Keep the test commands exact and cap their total size.
export const LinkedAssignmentResult = Schema.Struct({
  runId: RunId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  repositoryKey: Schema.NullOr(AssignmentText),
  branch: Schema.NullOr(GitRefName.check(Schema.isMaxLength(512))),
  evidence: Schema.Array(AssignmentEvidenceRef).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  tests: AssignmentResult.fields.tests.check(
    Schema.makeFilter(
      (tests) => tests.reduce((size, test) => size + test.command.length, 0) <= 8192,
    ),
  ),
  testsOmitted: NonNegativeInt,
  push: AssignmentResult.fields.push,
  review: Schema.NullOr(AssignmentReview),
  reviewer: Schema.NullOr(AssignmentReviewer),
});
export type LinkedAssignmentResult = typeof LinkedAssignmentResult.Type;

export const AssignmentAttemptLocation = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
});
export const AssignmentRestartLineage = Schema.Struct({
  assignmentId: ThreadId,
  previous: AssignmentAttemptLocation.mapFields((fields) => ({
    ...fields,
    threadId: ThreadId,
  })),
});
