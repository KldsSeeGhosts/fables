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
import { useGT } from "gt-react-native";
import { useContext, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { CaptainPeerHandoffClearAction } from "./CaptainPeerHandoffClearAction";

type ExecutionRecord = NonNullable<CaptainAssignmentExecution["record"]>;
type Change = CaptainAssignmentRecordInput["change"];

const shortCommit = (commit: string) => commit.slice(0, 12);

function ReviewControls(props: {
  readonly record: ExecutionRecord;
  readonly busy: boolean;
  readonly submit: (expectedRevision: number, change: Change) => Promise<boolean>;
}) {
  const gt = useGT();
  const [targetBranch, setTargetBranch] = useState("");
  const [baseCommit, setBaseCommit] = useState("");
  const [commit, setCommit] = useState("");
  const [integrating, setIntegrating] = useState(false);
  const { record, busy, submit } = props;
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
    <View className="gap-2 pt-1">
      <View className="flex-row flex-wrap gap-2">
        {record.review === "approved" ? (
          <>
            <Button
              size="compact"
              tone="primary"
              disabled={busy}
              label={gt`Mark integrated`}
              onPress={() => setIntegrating((open) => !open)}
            />
            <Button
              size="compact"
              tone="text"
              disabled={busy}
              label={gt`Reopen review`}
              onPress={() => review("reopened")}
            />
          </>
        ) : (
          <>
            <Button
              size="compact"
              tone="primary"
              disabled={busy}
              label={gt`Mark reviewed`}
              onPress={() => review("approved")}
            />
            {record.review === "changes_requested" ? null : (
              <Button
                size="compact"
                disabled={busy}
                label={gt`Request changes`}
                onPress={() => review("changes_requested")}
              />
            )}
          </>
        )}
      </View>
      {integrating ? (
        <View className="items-start gap-2">
          <TextInput
            accessibilityLabel={gt`Target branch`}
            placeholder={gt`Target branch`}
            value={targetBranch}
            onChangeText={setTargetBranch}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            editable={!busy}
            className="min-h-10 w-full rounded-lg border border-border bg-grouped-card px-3 py-2 font-mono text-sm text-foreground"
          />
          <TextInput
            accessibilityLabel={gt`Base commit`}
            placeholder={gt`Base commit`}
            value={baseCommit}
            onChangeText={setBaseCommit}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            className="min-h-10 w-full rounded-lg border border-border bg-grouped-card px-3 py-2 font-mono text-sm text-foreground"
          />
          <TextInput
            accessibilityLabel={gt`Integration commit`}
            placeholder={gt`Full commit hash that landed`}
            value={commit}
            onChangeText={setCommit}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            onSubmitEditing={() => void integrate()}
            className="min-h-10 w-full rounded-lg border border-border bg-grouped-card px-3 py-2 font-mono text-sm text-foreground"
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || landing === null}
            label={gt`Save`}
            onPress={() => void integrate()}
          />
        </View>
      ) : null}
    </View>
  );
}

function Evidence(props: { readonly record: ExecutionRecord }) {
  const gt = useGT();
  const { result, review, integration } = props.record;
  const push = {
    not_attempted: gt`Not pushed`,
    succeeded: gt`Pushed`,
    failed: gt`Push failed`,
    unknown: gt`Push unknown`,
  }[result.push];
  const facts = [
    push,
    review === "approved"
      ? gt({ context: "review decision" })`Approved`
      : review === "changes_requested"
        ? gt`Changes requested`
        : review === "reopened"
          ? gt`Review reopened`
          : review === "discarded"
            ? gt({ context: "review decision" })`Discarded`
            : null,
    integration?.commit != null
      ? gt`Integrated in ${{ commit: shortCommit(integration.commit) }}`
      : integration === null
        ? null
        : integration.outcome === "conflicted"
          ? gt`Integration conflicted`
          : gt`Integration failed`,
  ].filter((fact): fact is string => fact !== null);
  return (
    <>
      {result.evidence.map((evidence) => (
        <Text
          key={`${evidence.kind}:${evidence.id}`}
          className="text-xs text-foreground-muted"
          numberOfLines={1}
        >
          {`${
            evidence.kind === "commit"
              ? gt`Commit`
              : evidence.kind === "diff"
                ? gt`Diff`
                : gt`Artifact`
          } ${evidence.kind === "commit" ? shortCommit(evidence.id) : evidence.id}${
            assignmentEvidenceAvailability(evidence) === "unavailable"
              ? ` · ${gt`Not captured`}`
              : ""
          }`}
        </Text>
      ))}
      {result.tests.length === 0 ? (
        <Text className="text-xs text-foreground-muted">{gt`No tests recorded.`}</Text>
      ) : (
        result.tests.map((test) => (
          <Text key={test.command} className="text-xs text-foreground-muted" numberOfLines={1}>
            <Text
              className={
                test.outcome === "passed"
                  ? "text-xs text-success-foreground"
                  : test.outcome === "failed"
                    ? "text-xs text-danger-foreground"
                    : "text-xs text-foreground-muted"
              }
            >
              {test.outcome === "passed"
                ? gt({ context: "test outcome" })`Passed`
                : test.outcome === "failed"
                  ? gt({ context: "test outcome" })`Failed`
                  : gt({ context: "test outcome" })`Not run`}
            </Text>
            {` ${test.command}`}
          </Text>
        ))
      )}
      <Text
        className={
          result.push === "failed"
            ? "text-xs text-danger-foreground"
            : "text-xs text-foreground-muted"
        }
      >
        {facts.join(" · ")}
      </Text>
      {result.limitations.map((limitation) => (
        <Text key={limitation} className="text-xs text-foreground-muted">
          {`• ${limitation}`}
        </Text>
      ))}
    </>
  );
}

function ExecutionDetails(props: {
  readonly assignment: CaptainAssignmentCard;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const { assignment } = props;
  const { environmentId } = assignment;
  const target = { threadId: props.threadId, runId: props.runId };
  const execution = serverEnvironment.captainAssignmentExecution({ environmentId, input: target });
  const query = useEnvironmentQuery(execution);
  const canRecord = useAtomValue(
    serverEnvironment.recordCaptainAssignmentResult.permissionAtom(environmentId),
  );
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  // Relay links are read-only for review, like fleet ownership on web.
  const canEdit =
    canRecord && connection !== null && connection.target._tag !== "RelayConnectionTarget";
  const record = useAtomCommand(serverEnvironment.recordCaptainAssignmentResult, {
    label: "captain assignment record",
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const { environments } = useEnvironments();
  const projects = useProjects();
  const refresh = () => {
    registry.refresh(execution);
    for (const id of new Set([environmentId, assignment.ownerEnvironmentId])) {
      registry.refresh(serverEnvironment.captainAssignmentsLive({ environmentId: id, input: {} }));
    }
  };
  const submit = async (expectedRevision: number, change: Change) => {
    setBusy(true);
    const result = await record({ environmentId, input: { ...target, expectedRevision, change } });
    setBusy(false);
    if (result._tag === "Success") {
      refresh();
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const error = squashAtomCommandFailure(result);
    if (isStaleAssignmentRevision(error)) {
      refresh();
      Dialog.alert(
        gt`This result changed before your review was saved`,
        gt`The latest result is shown now. Review it and try again.`,
      );
    } else {
      Dialog.alert(gt`Could not record the review`, String(error));
    }
    return false;
  };
  const data = query.data;
  if (data === null) {
    return (
      <Text className="text-xs text-foreground-muted">
        {query.error ??
          (assignment.statusAvailable
            ? gt`Loading result…`
            : gt`The machine running this work is offline.`)}
      </Text>
    );
  }
  const host = environments.find((entry) => entry.environmentId === environmentId)?.label;
  const project = projects.find(
    (entry) => entry.environmentId === environmentId && entry.id === data.projectId,
  );
  const baseCommit = data.attempt?.workspace?.baseCommit ?? null;
  return (
    <>
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {[
          project?.title ?? data.projectId,
          host ?? environmentId,
          baseCommit === null ? null : gt`from ${{ commit: shortCommit(baseCommit) }}`,
        ]
          .filter((part): part is string => part !== null)
          .join(" · ")}
      </Text>
      {data.record === null ? (
        <Text className="text-xs text-foreground-muted">{gt`No result recorded yet.`}</Text>
      ) : (
        <>
          <Evidence record={data.record} />
          {canEdit ? <ReviewControls record={data.record} busy={busy} submit={submit} /> : null}
        </>
      )}
    </>
  );
}

/** Repo, host, evidence, tests and review controls for one assignment, read on demand. */
export function CaptainAssignmentDetails(props: {
  readonly assignment: CaptainAssignmentCard;
  readonly inset: number;
  readonly initiallyOpen?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(props.initiallyOpen ?? false);
  const { threadId, runId } = props.assignment;
  const hasResultTarget = threadId !== null && runId !== null;
  if (!hasResultTarget && !captainAssignmentCanClearPeerHandoff(props.assignment)) return null;
  return (
    <View className="gap-1 pb-2 pr-3" style={{ paddingLeft: props.inset }}>
      <View className="flex-row flex-wrap items-center gap-2">
        {hasResultTarget ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={gt`Result for ${{ title: props.assignment.title }}`}
            onPress={() => setOpen((value) => !value)}
            className="self-start py-1"
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {open ? gt`Hide result` : gt`Result`}
            </Text>
          </Pressable>
        ) : null}
        <CaptainPeerHandoffClearAction assignment={props.assignment} />
      </View>
      {open && threadId !== null && runId !== null ? (
        <ExecutionDetails assignment={props.assignment} threadId={threadId} runId={runId} />
      ) : null}
    </View>
  );
}
