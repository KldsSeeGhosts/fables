import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import {
  CommandId,
  type CaptainId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2RpcSchemas,
  type ScopedThreadRef,
  type SoloDecisionInput,
  type SoloDecisionTarget,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useContext, useLayoutEffect } from "react";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironment } from "../../state/environments";
import { soloFocus, useFocusSolo } from "../../state/soloInbox";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  selectedPendingUserInputOptionDescriptions,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  getSoloRequestCardsAtom,
  matchSoloDecision,
  soloFailure,
  type SoloRequestCardsAtom,
  SOLO_REQUEST_KIND_LABEL,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/solo-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  approvalTextParts,
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, MessageCircleQuestionIcon, ShieldIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { ComposerRequestCard, DUET_REQUEST_CLASS } from "../chat/ComposerRequestCard";
import { SoloMoon } from "../chat/SoloMoon";

const WAITING_MOON = { phase: "waiting", dimmed: false } as const;
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ApprovalText } from "../chat/ApprovalText";
import {
  ComposerPendingApprovalActions,
  DEFAULT_APPROVAL_OPTIONS,
} from "../chat/ComposerPendingApprovalActions";
import { Button, ContentButton, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { useCaptainAssignmentsAtom } from "./captainsDirectory";

const decisionKey = (target: SoloDecisionTarget) =>
  JSON.stringify([target.environmentId, target.threadId, target.requestId]);
type SavedDecision = {
  card: SoloRequestCard;
  answer?: string;
  review?: boolean;
  rejectedRevision?: string;
  status?: "resolved" | "unavailable" | "denied" | "failed" | "sending";
};

type SoloReceipt = NonNullable<
  typeof OrchestrationV2RpcSchemas.subscribePendingRequests.output.Type.recentAnswers
>[number];

function answerText(
  answers: NonNullable<OrchestrationV2RuntimeRequest["answers"]>,
  questions: SoloReceipt["questions"] = [],
) {
  return Object.entries(answers)
    .flatMap(([id, raw]) => {
      const question = questions.find((q) => q.id === id);
      return (Array.isArray(raw) ? raw : [raw]).flatMap((value: unknown) => {
        if (typeof value !== "string") return [];
        const option = question?.options.find(
          (o) => (o.value ?? o.label) === value || value.startsWith(`${o.value ?? o.label}\n\n`),
        );
        return option
          ? [option.label + value.slice((option.value ?? option.label).length)]
          : [value];
      });
    })
    .join(", ");
}

function Receipt({
  title,
  request,
  questions,
  prompt,
  decisionLabel,
}: {
  title: string;
  request: OrchestrationV2RuntimeRequest;
  questions: SoloReceipt["questions"];
  prompt: SoloReceipt["prompt"];
  decisionLabel: SoloReceipt["decisionLabel"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const option = DEFAULT_APPROVAL_OPTIONS.find((o) => o.decision === request.decision);
  const answer =
    decisionLabel ??
    (option
      ? resolve(option.label)
      : request.decision === "acceptAlways"
        ? gt`Always allow`
        : answerText(request.answers ?? {}, questions));
  return (
    <article aria-label={title} className={DUET_REQUEST_CLASS}>
      <p>{title}</p>
      {prompt && <p>{prompt}</p>}
      {questions?.map((q) => (
        <p key={q.id}>{q.question}</p>
      ))}
      <p role="status" className="whitespace-pre-wrap wrap-anywhere">
        {answer ? gt`Answered: ${{ answer }}` : gt`Request resolved`}
      </p>
    </article>
  );
}
const savedDecisions = Atom.family((key: string) =>
  Atom.make<Record<string, SavedDecision>>({}).pipe(
    Atom.setIdleTTL(30 * 60_000),
    Atom.withLabel(`solo-decisions:${key}`),
  ),
);

export function SoloRequestStrip({
  parent,
  captainId,
  duet = false,
  dock = false,
  inline = false,
  focusReady = true,
  belongs,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly duet?: boolean;
  readonly dock?: boolean;
  readonly inline?: boolean;
  readonly focusReady?: boolean;
  readonly belongs?: (thread: ScopedThreadRef, runId: SoloDecisionTarget["runId"]) => boolean;
}) {
  const gt = useGT();
  const assignments = useCaptainAssignmentsAtom();
  const cardsAtom = getSoloRequestCardsAtom({
    parent,
    captainId,
    children: environmentThreadShells.childThreadInputsAtom(parent),
    assignments,
    viaEnvironmentId: parent.environmentId,
    connectionPhase: environmentPresentations.connectionPhaseAtom,
    pendingRequests: orchestrationEnvironment.v2.pendingRequests,
    linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
  });
  const index = useAtomValue(assignments);
  const sources = index?.byEnvironment.get(parent.environmentId)?.get(captainId);
  const inParent = (thread: ScopedThreadRef, runId: SoloDecisionTarget["runId"]) =>
    (thread.environmentId === parent.environmentId ||
      sources?.some(
        (row) =>
          row.sourceThreadId === parent.threadId &&
          row.environmentId === thread.environmentId &&
          row.threadId === thread.threadId &&
          (!runId || !row.runId || row.runId === runId),
      )) &&
    (!belongs || belongs(thread, runId));
  const cards = useAtomValue(cardsAtom).filter((card) =>
    inParent(card.thread, card.request ? (card.decisionTarget?.runId ?? null) : null),
  );
  const parentKey = JSON.stringify([parent.environmentId, parent.threadId]);
  const [saved, setSaved] = useAtom(savedDecisions(parentKey));
  const receipts = useAtomValue(
    Atom.make((get) => {
      const result = new Map<string, React.ReactNode>();
      if (dock) return result;
      for (const row of sources ?? []) {
        const { environmentId, threadId, title } = row;
        if (
          !threadId ||
          row.sourceThreadId !== parent.threadId ||
          row.delivery !== "destination_accepted" ||
          !inParent({ environmentId, threadId }, row.runId) ||
          row.id.startsWith("peer:") ||
          row.id.includes("route:") ||
          row.id.includes("scratch:")
        )
          continue;
        const direct =
          get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";
        const snapshot = direct
          ? get(orchestrationEnvironment.v2.pendingRequests({ environmentId, input: { threadId } }))
          : environmentId !== parent.environmentId
            ? get(
                orchestrationEnvironment.v2.linkedPendingRequests({
                  environmentId: parent.environmentId,
                  input: { environmentId, threadId },
                }),
              )
            : null;
        if (snapshot?._tag !== "Success") continue;
        for (const {
          request,
          itemId,
          runId,
          questions: original,
          prompt,
          decisionLabel,
        } of snapshot.value.recentAnswers ?? []) {
          if (
            request.status !== "resolved" ||
            (runId !== null
              ? row.runId !== runId
              : sources?.some(
                  (other) =>
                    other.cardKey !== row.cardKey &&
                    other.environmentId === environmentId &&
                    other.threadId === threadId,
                ))
          )
            continue;
          const key = JSON.stringify([environmentId, threadId, request.id]);
          const previous = saved[key]?.card;
          let item = snapshot.value.turnItems.find((entry) => entry.id === itemId);
          if (
            !original &&
            !item &&
            request.kind === "user_input" &&
            previous?.state !== "question"
          ) {
            const input = { threadId, itemId, revision: "live" };
            const detail = direct
              ? get(orchestrationEnvironment.turnItem({ environmentId, input }))
              : get(
                  peerLinkEnvironment.threadItem({
                    environmentId: parent.environmentId,
                    input: { environmentId, ...input },
                  }),
                );
            if (detail._tag === "Success") item = detail.value.item ?? undefined;
          }
          const questions =
            item?.type === "user_input_request" &&
            item.id === itemId &&
            item.threadId === threadId &&
            item.runId === runId &&
            item.requestId === request.id &&
            item.nodeId === request.nodeId
              ? item.questions
              : previous?.state === "question"
                ? previous.question.questions
                : undefined;
          result.set(
            key,
            <Receipt
              key={key}
              title={title}
              request={request}
              prompt={prompt}
              decisionLabel={decisionLabel}
              questions={original ?? questions}
            />,
          );
        }
      }
      return result;
    }).pipe(Atom.setIdleTTL(0)),
  );
  const focus = useAtomValue(soloFocus(parentKey));
  const jump = useFocusSolo(parent);
  const rows = new Map(
    cards.map((card) => [
      JSON.stringify([card.thread.environmentId, card.thread.threadId, card.request?.id]),
      card,
    ]),
  );
  for (const [key, entry] of Object.entries(saved)) {
    if (!inParent(entry.card.thread, entry.card.decisionTarget?.runId ?? null)) continue;
    if (!rows.get(key)?.request || !("decisionTarget" in (rows.get(key) ?? {})))
      rows.set(key, entry.card);
  }
  if (dock && !cards.some((card) => card.request && card.decisionTarget)) return null;
  if (dock)
    return (
      <div className="flex max-h-24 flex-col overflow-auto">
        {cards.map((card) =>
          card.request && card.decisionTarget ? (
            <ContentButton
              key={decisionKey(card.decisionTarget)}
              variant="inset-row-multiline"
              onClick={() => {
                if (card.decisionTarget) jump({ target: card.decisionTarget });
              }}
            >
              <SoloMoon driver={null} state={WAITING_MOON} className="size-4" />
              <span className="truncate">{card.title}</span>
              <span className="truncate">
                {card.state === "question" ? card.question.questions[0]?.question : gt`Needs you`}
              </span>
              <ChevronRightIcon className="size-3" />
            </ContentButton>
          ) : null,
        )}
      </div>
    );
  for (const key of receipts.keys()) rows.delete(key);
  if (rows.size === 0 && receipts.size === 0) return null;
  return (
    <section
      aria-label={gt`Solo requests`}
      className={cn(
        "flex flex-col",
        !inline && "max-h-[min(22rem,36dvh)] overflow-y-auto overscroll-contain",
        duet ? "mb-2 gap-2 p-0.5" : "gap-1.5 px-2.5 pt-2",
      )}
    >
      {Array.from(receipts.values())}
      {Array.from(rows.values(), (card) => {
        const key = JSON.stringify([
          card.thread.environmentId,
          card.thread.threadId,
          card.request?.id,
        ]);
        return card.state === "stream-unavailable" ? (
          <p key={key} role="status" className="px-2.5 py-1 text-caption text-muted-foreground">
            {gt`Couldn't load requests from ${{ name: card.title }}.`}
          </p>
        ) : card.decisionTarget ? (
          <SoloDecision
            key={key}
            parent={parent}
            card={card}
            target={card.decisionTarget}
            cards={cardsAtom}
            saved={saved[key]}
            focus={focusReady ? focus : null}
            save={(entry) => setSaved((current) => ({ ...current, [key]: entry }))}
          />
        ) : (
          <SoloRequest key={key} parent={parent} card={card} duet={duet} />
        );
      })}
    </section>
  );
}

function SoloDecision({
  parent,
  card,
  target,
  cards,
  focus,
  saved,
  save,
}: {
  parent: ScopedThreadRef;
  card: SoloRequestCard;
  target: SoloDecisionTarget;
  cards: SoloRequestCardsAtom;
  focus: { target: SoloDecisionTarget } | null;
  saved: SavedDecision | undefined;
  save: (entry: SavedDecision) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const registry = useContext(RegistryContext);
  const live = useAtomValue(cards);
  const focused = focus && decisionKey(focus.target) === decisionKey(target) ? focus : null;
  const [opened, setOpened] = useState(saved?.card.decisionTarget ?? focused?.target ?? target);
  const busy = saved?.status === "sending";
  const lock = useRef(false);
  const [note, setNote] = useAtom(noteAtom(JSON.stringify([viaKey(parent), decisionKey(target)])));
  const ref = useRef<HTMLElement>(null);
  const clearFocus = useFocusSolo(parent);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the requested timeline entry after navigation
  useLayoutEffect(() => {
    if (!focused) return;
    ref.current?.scrollIntoView({ block: "center" });
    ref.current?.focus({ preventScroll: true });
    if (!saved && matchSoloDecision(live, focused.target).status !== "current")
      save({ card, review: true });
    clearFocus(null);
  }, [focused, live, clearFocus, save, card, saved]);
  const via = parent.environmentId;
  const enabled =
    useEnvironment(via)?.serverConfig?.environment.capabilities.linkSoloDecisions === true;
  const relayAllowed = useAtomValue(peerLinkEnvironment.answerSolo.permissionAtom(via));
  const directAllowed = useAtomValue(
    threadEnvironment.respondToRequestPermissionAtom(target.environmentId),
  );
  const relay = useAtomCommand(peerLinkEnvironment.answerSolo, { reportFailure: false });
  const direct = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const match = matchSoloDecision(live, opened);
  const single =
    card.state === "question" && card.question.questions.length === 1
      ? card.question.questions[0]
      : undefined;
  const annotated =
    single && single.allowCustomAnswer === true && !single.multiSelect && single.options.length > 0
      ? single
      : null;
  const allowed = card.linked ? relayAllowed : directAllowed;
  const available =
    match.status !== "unavailable" &&
    (!card.linked || enabled) &&
    allowed &&
    (card.state === "question"
      ? card.question.responseCapability !== "not_resumable"
      : card.state === "approval" && card.approval.responseCapability === "live");
  const review = saved?.review || match.status !== "current" || saved?.status === "resolved";
  const disabled = busy || !available || review;
  const send = async (
    response: Pick<SoloDecisionInput, "decision" | "answers">,
    answer: string,
  ) => {
    if (
      lock.current ||
      disabled ||
      saved?.answer !== undefined ||
      matchSoloDecision(registry.get(cards), opened).status !== "current"
    )
      return;
    lock.current = true;
    save({ card, status: "sending" });
    // Feedback is reserved for declined approvals. A note is part of a custom answer.
    const payload =
      annotated && typeof response.answers?.[annotated.id] === "string" && note.trim()
        ? { answers: { [annotated.id]: `${response.answers[annotated.id]}\n\n${note.trim()}` } }
        : response;
    const result = card.linked
      ? await relay({ environmentId: via, input: { ...opened, ...payload } })
      : await direct({
          environmentId: opened.environmentId,
          input: {
            type: "runtime-request.respond",
            commandId: CommandId.make(randomUUID()),
            threadId: opened.threadId,
            requestId: opened.requestId,
            expectedRevision: opened.revision,
            ...payload,
          },
        });
    if (result._tag === "Success") {
      const status = result.value && "status" in result.value ? result.value.status : "accepted";
      if (status === "accepted") save({ card, answer });
      else if (status === "resolved") save({ card, status });
      else if (status === "changed")
        save({ card, review: true, rejectedRevision: opened.revision });
      else save({ card, review: true, status: "unavailable" });
    } else {
      const failure = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
      const status = soloFailure(failure, card.linked);
      if (status === "resolved") save({ card, status });
      else if (status === "changed")
        save({ card, review: true, rejectedRevision: opened.revision });
      else save({ card, review: true, status: status === "incompatible" ? "failed" : status });
    }
    lock.current = false;
  };
  const linked = useLinkedThreadOpener(parent, { ...card.thread, label: card.title }, card.title, {
    decisionTarget: target,
    requestId: target.requestId,
  });
  return (
    <article ref={ref} tabIndex={-1} className={DUET_REQUEST_CLASS} aria-label={card.title}>
      <div className="flex items-center gap-2 text-meta text-muted-foreground">
        <SoloMoon driver={null} state={WAITING_MOON} className="size-5" />
        <span className="flex-1">{card.title}</span>
        <InlineButton onClick={() => linked?.open("panel")}>
          <T>Open Solo</T>
        </InlineButton>
      </div>
      {saved?.status === "resolved" ? (
        <p role="status">{gt`Request resolved`}</p>
      ) : saved?.answer !== undefined ? (
        <div role="status">
          {saved.card.state === "question" &&
            saved.card.question.questions.map((q) => <p key={q.id}>{q.question}</p>)}
          <p className="whitespace-pre-wrap wrap-anywhere">{gt`Answered: ${{ answer: saved.answer }}`}</p>
        </div>
      ) : (
        <>
          {(!available || review) && (
            <div role="alert">
              {!allowed || saved?.status === "denied"
                ? gt`Permission denied. Open Solo to check access. Your draft is saved.`
                : saved?.status === "failed"
                  ? gt`Couldn't send the response. Your draft is saved.`
                  : !available || saved?.status === "unavailable"
                    ? gt`Request unavailable. Your draft is saved.`
                    : gt`Request updated. Review it before sending again.`}
              {available && saved?.rejectedRevision !== target.revision && (
                <InlineButton
                  onClick={() => {
                    setOpened(target);
                    save({ card });
                  }}
                >
                  {saved?.status ? <T>Try again</T> : <T>Review update</T>}
                </InlineButton>
              )}
            </div>
          )}
          {card.state === "question" && (
            <QuestionFields
              duet
              question={{
                ...card.question,
                questions: card.question.questions.map((question) => ({
                  ...question,
                  allowCustomAnswer:
                    question.allowCustomAnswer !== false &&
                    (question.options.length === 0 || question.allowCustomAnswer === true) &&
                    !(
                      question.multiSelect &&
                      question.required &&
                      question.minSelections !== undefined
                    ),
                })),
              }}
              disabled={disabled}
              canAnswer
              note={
                annotated && (
                  <Input
                    aria-label={gt`Optional note`}
                    placeholder={gt`Optional note`}
                    disabled={disabled}
                    value={note}
                    onChange={(e) => {
                      setNote(e.target.value);
                      save({ card });
                    }}
                  />
                )
              }
              draftKey={JSON.stringify([viaKey(parent), decisionKey(target)])}
              onEdit={() => {
                if (!disabled) save({ card });
              }}
              onSubmit={(answers) =>
                void send(
                  { answers },
                  answerText(answers, card.question.questions) +
                    (annotated && note.trim() ? `\n\n${note.trim()}` : ""),
                )
              }
            />
          )}
          {card.state === "approval" && (
            <>
              {card.approval.detail && <RequestText text={card.approval.detail} command duet />}
              {card.approval.reason && <RequestText text={card.approval.reason} duet />}
              {card.approval.files?.map((file) => (
                <RequestText key={file.path} text={file.path} duet />
              ))}
              {card.approval.options?.map(
                (option) => option.warning && <p key={option.decision}>{option.warning}</p>,
              )}
              <ComposerPendingApprovalActions
                duet
                showShortcutHints={false}
                requestId={target.requestId}
                isResponding={busy}
                canRespond={!disabled}
                options={(
                  card.approval.options ??
                  DEFAULT_APPROVAL_OPTIONS.map((option) => ({
                    ...option,
                    label: resolve(option.label),
                  }))
                ).filter(
                  ({ decision }) =>
                    decision === "accept" || decision === "decline" || decision === "cancel",
                )}
                onRespondToApproval={async (_, decision) => {
                  if (decision === "accept" || decision === "decline" || decision === "cancel")
                    await send(
                      { decision },
                      card.approval.options?.find((o) => o.decision === decision)?.label ??
                        resolve(
                          DEFAULT_APPROVAL_OPTIONS.find((o) => o.decision === decision)!.label,
                        ),
                    );
                }}
              />
            </>
          )}
        </>
      )}
    </article>
  );
}

function SoloRequest({
  parent,
  card,
  duet,
}: {
  readonly parent: ScopedThreadRef;
  readonly card: SoloRequestCard;
  readonly duet: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { thread, request } = card;
  const linked = useLinkedThreadOpener(
    parent,
    thread.environmentId === parent.environmentId ? undefined : { ...thread, label: card.title },
    card.title,
  );
  const hasPermission = useAtomValue(
    threadEnvironment.respondToRequestPermissionAtom(thread.environmentId),
  );
  const approve = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const answer = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const responseLocked = useRef(false);
  const [responseStatus, setResponseStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const input = { threadId: thread.threadId, requestId: request.id };
  const send = async (run: () => ReturnType<typeof approve>) => {
    if (!hasPermission || responseLocked.current) return;
    responseLocked.current = true;
    setResponseStatus("sending");
    setError(null);
    const result = await run();
    if (result._tag === "Success") {
      setResponseStatus("sent");
    } else {
      responseLocked.current = false;
      setResponseStatus("idle");
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : gt`Couldn't send the response.`);
      }
    }
    return result;
  };
  const open = () => {
    if (linked?.mode === "linked") {
      linked.open("main");
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(thread),
      search: { request: request.id },
    });
  };
  const available =
    !card.linked &&
    (card.state === "approval"
      ? card.approval.responseCapability === "live"
      : card.state === "question" && card.question.responseCapability !== "not_resumable");
  const requestLabel = m(SOLO_REQUEST_KIND_LABEL[request.kind]);
  const warning =
    card.state === "approval"
      ? card.approval.options?.find((option) => option.warning)?.warning
      : undefined;
  return (
    <article
      aria-label={gt`${{ kind: requestLabel }} from ${{ title: card.title }}`}
      data-duet-request={
        duet ? (request.kind === "user_input" ? "question" : "approval") : undefined
      }
      className={
        duet
          ? cn(DUET_REQUEST_CLASS, request.kind !== "user_input" && "border-approval-boundary")
          : "flex shrink-0 min-w-0 flex-col gap-1.5 rounded-control border border-border bg-card px-2.5 py-2"
      }
    >
      {duet ? (
        <div className="flex min-w-0 items-center gap-2">
          {/* A request is always the gold waiting moon, whichever provider asks. */}
          <SoloMoon driver={null} state={WAITING_MOON} className="size-5.5 p-0.5" />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {request.kind === "user_input" ? (
              <span className="text-meta text-muted-foreground">
                {gt`${{ name: card.title }} asks`}
              </span>
            ) : (
              <>
                <span className="min-w-0 truncate text-label text-foreground">{card.title}</span>
                <span className="text-meta text-muted-foreground">
                  {request.kind === "command" ? gt`wants to run a command` : requestLabel}
                </span>
              </>
            )}
          </div>
          <ComposerRequestCard.Pill
            tone="ghost"
            className={cn(
              "min-h-6.5 gap-0.5 text-meta",
              (!available || !hasPermission) && "text-(--duet-link,var(--primary))",
            )}
            onClick={open}
          >
            <T>Open Solo</T>
            <ChevronRightIcon aria-hidden className="size-3" />
          </ComposerRequestCard.Pill>
        </div>
      ) : (
        <div className="flex min-w-0 items-start gap-2">
          {request.kind === "user_input" ? (
            <MessageCircleQuestionIcon
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-info-foreground"
            />
          ) : (
            <ShieldIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
          )}
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="min-w-0 truncate text-label text-foreground">{card.title}</span>
            <span className="text-caption text-muted-foreground">{requestLabel}</span>
            {card.model ? (
              <span className="text-caption text-muted-foreground">
                {formatModelSlugName(card.model)}
              </span>
            ) : null}
          </div>
          <InlineButton onClick={open}>
            <T>Open Solo</T>
          </InlineButton>
        </div>
      )}

      {card.state === "approval" ? (
        <>
          {card.approval.detail ? (
            <RequestText text={card.approval.detail} command duet={duet} />
          ) : null}
          {card.approval.files?.length ? (
            <RequestText
              text={card.approval.files.map((file) => file.path).join("\n")}
              command
              duet={duet}
            />
          ) : null}
          {card.approval.reason ? <RequestText text={card.approval.reason} duet={duet} /> : null}
          {warning ? <p className="text-caption text-warning-foreground">{warning}</p> : null}
          {available && hasPermission ? (
            <div className={cn("flex min-w-0", duet && "mt-1")}>
              <ComposerPendingApprovalActions
                designLabels
                showShortcutHints={false}
                duet={duet}
                requestId={request.id}
                isResponding={responseStatus !== "idle"}
                canRespond
                options={card.approval.options}
                alwaysAllow={alwaysAllow}
                onAlwaysAllowChange={setAlwaysAllow}
                onRespondToApproval={(_id, decision) =>
                  send(() =>
                    approve({ environmentId: thread.environmentId, input: { ...input, decision } }),
                  )
                }
              />
            </div>
          ) : null}
        </>
      ) : card.state === "question" ? (
        <QuestionFields
          question={card.question}
          duet={duet}
          disabled={responseStatus !== "idle" || !available || !hasPermission}
          canAnswer={available && hasPermission}
          onSubmit={(answers) =>
            void send(() =>
              answer({
                environmentId: thread.environmentId,
                input: { ...input, answers },
              }),
            )
          }
        />
      ) : null}

      {card.state === "loading" ? (
        <p className="text-caption text-muted-foreground">
          <T>Loading request…</T>
        </p>
      ) : card.state === "unavailable" ? (
        <p role="status" className="text-caption text-muted-foreground">
          <T>Couldn't load this request. Open Solo to view it.</T>
        </p>
      ) : card.linked ? (
        <p className="text-caption text-muted-foreground">
          <T>Connect to the Solo's machine to reply.</T>
        </p>
      ) : !available ? (
        <p className="text-caption text-muted-foreground">
          <T>The provider process for this request is no longer available.</T>
        </p>
      ) : !hasPermission ? (
        <p className="text-caption text-muted-foreground">
          <T>This connection cannot respond to this request.</T>
        </p>
      ) : null}
      {responseStatus === "sent" ? (
        <p role="status" className="text-caption text-muted-foreground">
          <T>Response sent. Waiting for the Solo.</T>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-error-foreground">
          {error}
        </p>
      ) : null}
    </article>
  );
}

function RequestText({
  text,
  command = false,
  duet = false,
}: {
  readonly text: string;
  readonly command?: boolean;
  readonly duet?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const clip = text.split("\n", 3).slice(0, 2).join("\n").slice(0, 160);
  const long = clip.length < text.length;
  const preview = command
    ? approvalTextParts(clip)
        .parts.map((part) => part.text)
        .join("")
    : clip;
  return (
    <div className="min-w-0">
      {expanded && command ? (
        <ApprovalText text={text} />
      ) : (
        <p
          className={cn(
            "whitespace-pre-wrap wrap-anywhere",
            command
              ? duet
                ? "rounded-lg bg-(--code-background,var(--muted)) px-2.5 py-2 font-mono text-meta"
                : "rounded-control bg-muted px-2 py-1 font-mono text-caption"
              : duet
                ? "text-meta text-muted-foreground"
                : "text-meta text-foreground",
          )}
        >
          {expanded ? text : preview}
          {!expanded && long ? "…" : null}
        </p>
      )}
      {long ? (
        <InlineButton aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <T>Show less</T> : <T>Show more</T>}
        </InlineButton>
      ) : null}
    </div>
  );
}

const viaKey = (parent: ScopedThreadRef) => JSON.stringify([parent.environmentId, parent.threadId]);
const noteAtom = Atom.family((key: string) =>
  Atom.make("").pipe(Atom.setIdleTTL(30 * 60_000), Atom.withLabel(`solo-note:${key}`)),
);
const draftAtom = Atom.family((key: string) =>
  Atom.make<ReturnType<typeof seedUserInputDraftAnswers> | null>(null).pipe(
    Atom.setIdleTTL(30 * 60_000),
    Atom.withLabel(`solo-draft:${key}`),
  ),
);

function QuestionFields({
  draftKey,
  note,
  onEdit,
  question,
  disabled,
  canAnswer,
  onSubmit,
  duet,
}: {
  readonly note?: React.ReactNode;
  readonly draftKey?: string;
  readonly onEdit?: () => void;
  readonly question: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly canAnswer: boolean;
  readonly duet: boolean;
  readonly onSubmit: (
    answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>,
  ) => void;
}) {
  const gt = useGT();
  const [stored, setStored] = useAtom(draftAtom(draftKey ?? "legacy"));
  const [local, setLocal] = useState(() => seedUserInputDraftAnswers(question.questions, {}));
  const drafts = draftKey ? (stored ?? local) : local;
  const setDrafts = (update: (current: typeof drafts) => typeof drafts) => {
    onEdit?.();
    if (draftKey) setStored(update(drafts));
    else setLocal(update);
  };
  const answers = buildPendingUserInputAnswers(question.questions, drafts);
  const single = question.questions.length === 1 ? question.questions[0] : undefined;
  const inlineSend = !note && duet && single !== undefined && single.allowCustomAnswer !== false;
  const customDraft = single ? drafts[single.id]?.customAnswer?.trim() : undefined;
  const submit = () => {
    if (answers !== null) onSubmit(answers);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {question.questions.map((item, index) => (
        <div key={item.id} className="flex min-w-0 flex-col gap-1.5">
          {duet ? (
            <p className="duet-question-text text-label text-foreground">{item.question}</p>
          ) : (
            <RequestText text={item.question} />
          )}
          {canAnswer ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {item.options.map((option) => {
                  const value = option.value ?? option.label;
                  const selected = isPendingUserInputOptionSelected(item, drafts[item.id], value);
                  const onClick = () =>
                    setDrafts((current) => ({
                      ...current,
                      [item.id]: togglePendingUserInputOptionSelection(
                        item,
                        current[item.id],
                        value,
                      ),
                    }));
                  return duet ? (
                    <ComposerRequestCard.Pill
                      key={value}
                      tone={selected ? "primary" : "soft"}
                      aria-pressed={selected}
                      aria-description={option.description}
                      disabled={disabled}
                      onClick={onClick}
                    >
                      {option.label}
                    </ComposerRequestCard.Pill>
                  ) : (
                    <Button
                      key={value}
                      size="sm"
                      variant={selected ? "secondary" : "ghost"}
                      aria-pressed={selected}
                      aria-description={option.description}
                      disabled={disabled}
                      onClick={onClick}
                    >
                      {option.label}
                    </Button>
                  );
                })}
              </div>
              {duet &&
                selectedPendingUserInputOptionDescriptions(item, drafts[item.id]).map(
                  ({ value, description }) => (
                    <p key={value} className="text-meta text-muted-foreground">
                      {description}
                    </p>
                  ),
                )}
              {item.allowCustomAnswer !== false ? (
                <SoloAnswerField
                  duet={duet}
                  aria-label={gt`Custom answer for question ${{ number: index + 1 }}`}
                  disabled={disabled}
                  value={drafts[item.id]?.customAnswer ?? ""}
                  onSend={inlineSend ? submit : undefined}
                  sendDisabled={disabled || !customDraft || answers === null}
                  onChange={(event) => {
                    const value = event.target.value;
                    setDrafts((current) => ({
                      ...current,
                      [item.id]: setPendingUserInputCustomAnswer(item, current[item.id], value),
                    }));
                  }}
                />
              ) : null}
            </>
          ) : null}
        </div>
      ))}
      {note}
      {canAnswer && duet && (!inlineSend || (answers !== null && !customDraft)) ? (
        <ComposerRequestCard.Pill
          tone="primary"
          className="self-start"
          disabled={disabled || answers === null}
          onClick={submit}
        >
          <T>Send answer</T>
        </ComposerRequestCard.Pill>
      ) : canAnswer && !duet ? (
        <Button
          size="sm"
          className="self-start"
          disabled={disabled || answers === null}
          onClick={submit}
        >
          <T>Send answer</T>
        </Button>
      ) : null}
    </div>
  );
}

function SoloAnswerField({
  duet,
  onSend,
  sendDisabled,
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & {
  duet: boolean;
  onSend: (() => void) | undefined;
  sendDisabled: boolean;
}) {
  const gt = useGT();
  return duet ? (
    <ComposerRequestCard.AnswerField {...props} onSend={onSend} sendDisabled={sendDisabled} />
  ) : (
    <Input {...props} placeholder={gt`Type an answer`} />
  );
}
