import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  assignmentEvidenceAvailability,
  captainAssignmentCanClearPeerHandoff,
  isStaleAssignmentRevision,
  parseAssignmentLanding,
  type CaptainAssignmentCard,
} from "@t3tools/client-runtime/state/captains";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  CaptainAssignmentExecution,
  CaptainAssignmentRecordInput,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { CaptainPeerHandoffClearAction } from "./CaptainPeerHandoffClearAction";

type ExecutionRecord = NonNullable<CaptainAssignmentExecution["record"]>;
type Change = CaptainAssignmentRecordInput["change"];

const shortCommit = (commit: string) => commit.slice(0, 12);

function useAssignmentRecording(
  assignment: CaptainAssignmentCard,
  target: { readonly threadId: ThreadId; readonly runId: RunId },
) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const { environmentId } = assignment;
  const canRecord = useAtomValue(
    serverEnvironment.recordCaptainAssignmentResult.permissionAtom(environmentId),
  );
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  const record = useAtomCommand(serverEnvironment.recordCaptainAssignmentResult, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const execution = serverEnvironment.captainAssignmentExecution({
    environmentId,
    input: target,
  });
  const refresh = () => {
    registry.refresh(execution);
    registry.refresh(serverEnvironment.captainAssignmentsLive({ environmentId, input: {} }));
    if (assignment.ownerEnvironmentId !== environmentId) {
      registry.refresh(
        serverEnvironment.captainAssignmentsLive({
          environmentId: assignment.ownerEnvironmentId,
          input: {},
        }),
      );
    }
  };
  const submit = async (expectedRevision: number, change: Change) => {
    const latest = readPreparedConnection(environmentId);
    if (latest === null || latest.target._tag === "RelayConnectionTarget") return false;
    setBusy(true);
    const result = await record({ environmentId, input: { ...target, expectedRevision, change } });
    setBusy(false);
    if (result._tag === "Success") {
      refresh();
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const error = squashAtomCommandFailure(result);
    const stale = isStaleAssignmentRevision(error);
    if (stale) refresh();
    toastManager.add(
      stale
        ? {
            type: "warning",
            title: gt`This result changed before your review was saved`,
            description: gt`The latest result is shown now. Review it and try again.`,
          }
        : {
            type: "error",
            title: gt`Could not record the review`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          },
    );
    return false;
  };
  return {
    // Relay links are read-only for review, like fleet ownership.
    canEdit: canRecord && connection !== null && connection.target._tag !== "RelayConnectionTarget",
    busy,
    submit,
    execution,
  };
}

function ReviewControls({
  record,
  busy,
  submit,
}: {
  readonly record: ExecutionRecord;
  readonly busy: boolean;
  readonly submit: (expectedRevision: number, change: Change) => Promise<boolean>;
}) {
  const gt = useGT();
  const [targetBranch, setTargetBranch] = useState("");
  const [baseCommit, setBaseCommit] = useState("");
  const [commit, setCommit] = useState("");
  const [integrating, setIntegrating] = useState(false);
  if (record.integration?.commit != null || record.review === "discarded") return null;
  const review = (decision: "approved" | "changes_requested" | "reopened") =>
    void submit(record.revision, { kind: "review", decision });
  const landing = parseAssignmentLanding(targetBranch, baseCommit, commit);
  const integrate = async () => {
    if (landing === null) return;
    const saved = await submit(record.revision, {
      kind: "integrate",
      integration: {
        ...landing,
        outcome: "landed",
        receipt: {
          id: `manual:${landing.commit}`,
          outcome: "landed",
          detail: null,
          actor: null,
          createdAt: new Date().toISOString(),
        },
      },
    });
    if (saved) {
      setIntegrating(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {record.review === "approved" ? (
          <>
            <Button size="xs" disabled={busy} onClick={() => setIntegrating((open) => !open)}>
              <T>Mark integrated</T>
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => review("reopened")}>
              <T>Reopen review</T>
            </Button>
          </>
        ) : (
          <>
            <Button size="xs" disabled={busy} onClick={() => review("approved")}>
              <T>Mark reviewed</T>
            </Button>
            {record.review === "changes_requested" ? null : (
              <Button
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={() => review("changes_requested")}
              >
                <T>Request changes</T>
              </Button>
            )}
          </>
        )}
      </div>
      {integrating ? (
        <form
          className="flex min-w-0 flex-col items-start gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void integrate();
          }}
        >
          <div className="flex w-full flex-col gap-1.5">
            <Input
              size="sm"
              autoFocus
              spellCheck={false}
              aria-label={gt`Target branch`}
              placeholder={gt`Target branch`}
              value={targetBranch}
              onChange={(event) => setTargetBranch(event.target.value)}
            />
            <Input
              size="sm"
              spellCheck={false}
              aria-label={gt`Base commit`}
              placeholder={gt`Base commit`}
              value={baseCommit}
              onChange={(event) => setBaseCommit(event.target.value)}
            />
            <Input
              size="sm"
              value={commit}
              spellCheck={false}
              aria-label={gt`Integration commit`}
              placeholder={gt`Full commit hash that landed`}
              onChange={(event) => setCommit(event.target.value)}
            />
          </div>
          <Button size="xs" type="submit" disabled={busy || landing === null}>
            <T>Save</T>
          </Button>
        </form>
      ) : null}
    </div>
  );
}

function Evidence({ record }: { readonly record: ExecutionRecord }) {
  const gt = useGT();
  const { result } = record;
  const pushLabel = {
    not_attempted: gt`Not pushed`,
    succeeded: gt`Pushed`,
    failed: gt`Push failed`,
    unknown: gt`Push unknown`,
  }[result.push];
  return (
    <>
      <ul className="flex flex-col gap-1">
        {result.evidence.map((evidence) => (
          <li key={`${evidence.kind}:${evidence.id}`} className="flex min-w-0 items-center gap-1.5">
            <Badge variant="outline" size="sm">
              {evidence.kind === "commit"
                ? gt`Commit`
                : evidence.kind === "diff"
                  ? gt`Diff`
                  : gt`Artifact`}
            </Badge>
            <span className="min-w-0 truncate font-mono">
              {evidence.kind === "commit" ? shortCommit(evidence.id) : evidence.id}
            </span>
            {assignmentEvidenceAvailability(evidence) === "unavailable" ? (
              <Badge variant="unavailable" size="sm">
                <T>Not captured</T>
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
      {result.tests.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {result.tests.map((test) => (
            <li key={test.command} className="flex min-w-0 items-center gap-1.5">
              <Badge
                size="sm"
                variant={
                  test.outcome === "passed"
                    ? "success"
                    : test.outcome === "failed"
                      ? "error"
                      : "secondary"
                }
              >
                {test.outcome === "passed"
                  ? gt({ context: "test outcome" })`Passed`
                  : test.outcome === "failed"
                    ? gt({ context: "test outcome" })`Failed`
                    : gt({ context: "test outcome" })`Not run`}
              </Badge>
              <span className="min-w-0 truncate font-mono">{test.command}</span>
            </li>
          ))}
        </ul>
      ) : (
        <span>
          <T>No tests recorded.</T>
        </span>
      )}
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge
          size="sm"
          variant={result.push === "failed" ? "warning" : "secondary"}
          aria-label={gt`Push: ${{ state: pushLabel }}`}
        >
          {pushLabel}
        </Badge>
        {record.review === null ? null : (
          <Badge
            size="sm"
            variant={record.review === "approved" ? "success" : "warning"}
            aria-label={gt`Review decision`}
          >
            {record.review === "approved"
              ? gt({ context: "review decision" })`Approved`
              : record.review === "changes_requested"
                ? gt`Changes requested`
                : record.review === "discarded"
                  ? gt({ context: "review decision" })`Discarded`
                  : gt`Review reopened`}
          </Badge>
        )}
        {record.integration?.commit != null ? (
          <Badge size="sm" variant="merged">
            {gt`Integrated in ${{ commit: shortCommit(record.integration.commit) }}`}
          </Badge>
        ) : record.integration === null ? null : (
          <Badge size="sm" variant="error">
            {record.integration.outcome === "conflicted"
              ? gt`Integration conflicted`
              : gt`Integration failed`}
          </Badge>
        )}
      </span>
      {result.limitations.length > 0 ? (
        <ul className="list-disc pl-4">
          {result.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ExecutionDetails({
  assignment,
  threadId,
  runId,
}: {
  readonly assignment: CaptainAssignmentCard;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const recording = useAssignmentRecording(assignment, { threadId, runId });
  const query = useEnvironmentQuery(recording.execution, messages);
  const { environments } = useEnvironments();
  const projects = useProjects();
  const execution = query.data;
  if (execution === null) {
    return (
      <span>
        {query.error !== null ? (
          query.error
        ) : assignment.statusAvailable ? (
          <T>Loading result…</T>
        ) : (
          <T>The machine running this work is offline.</T>
        )}
      </span>
    );
  }
  const host = environments.find(({ environmentId }) => environmentId === assignment.environmentId);
  const project = projects.find(
    (entry) => entry.environmentId === assignment.environmentId && entry.id === execution.projectId,
  );
  const baseCommit = execution.attempt?.workspace?.baseCommit ?? null;
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="truncate">{project?.title ?? execution.projectId}</span>
        <span className="truncate">{host?.label ?? assignment.environmentId}</span>
        {baseCommit === null ? null : (
          <span className="font-mono">{gt`from ${{ commit: shortCommit(baseCommit) }}`}</span>
        )}
      </span>
      {execution.record === null ? (
        <span>
          <T>No result recorded yet.</T>
        </span>
      ) : (
        <>
          <Evidence record={execution.record} />
          {recording.canEdit ? (
            <ReviewControls
              record={execution.record}
              busy={recording.busy}
              submit={recording.submit}
            />
          ) : null}
        </>
      )}
    </>
  );
}

/** Repo, host, evidence, tests and review controls for one assignment, read on demand. */
export function CaptainAssignmentDetails({
  assignment,
}: {
  readonly assignment: CaptainAssignmentCard;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { threadId, runId } = assignment;
  const hasResultTarget = threadId !== null && runId !== null;
  if (!hasResultTarget && !captainAssignmentCanClearPeerHandoff(assignment)) return null;
  return (
    <div className="pl-5.5 duet:pl-6.5">
      <div className="flex flex-wrap items-center gap-1">
        {hasResultTarget ? (
          <Button
            size="micro"
            variant="ghost-muted"
            aria-expanded={open}
            aria-label={gt`Result for ${{ title: assignment.title }}`}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <T>Hide result</T> : <T>Result</T>}
          </Button>
        ) : null}
        <CaptainPeerHandoffClearAction assignment={assignment} />
      </div>
      {open && threadId !== null && runId !== null ? (
        <div className="mt-1 flex flex-col gap-1.5 text-meta text-muted-foreground">
          <ExecutionDetails assignment={assignment} threadId={threadId} runId={runId} />
        </div>
      ) : null}
    </div>
  );
}
