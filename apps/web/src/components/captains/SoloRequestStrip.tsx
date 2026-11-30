import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type CaptainId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  createSoloRequestCardsAtom,
  selectSoloRequestTargets,
  SOLO_REQUEST_KIND_LABEL,
  type SoloRequestCard,
} from "@t3tools/client-runtime/state/captains";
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
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { MessageCircleQuestionIcon, ShieldIcon } from "lucide-react";
import { useState } from "react";

import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ApprovalText } from "../chat/ApprovalText";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { useCaptainAssignments } from "./captainsDirectory";

export function SoloRequestStrip({
  parent,
  captainId,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
}) {
  const gt = useGT();
  const assignments = useCaptainAssignments();
  const children = useAtomValue(environmentThreadShells.childThreadInputsAtom(parent));
  const cardsAtom = createSoloRequestCardsAtom({
    targets: Atom.make(selectSoloRequestTargets({ parent, captainId, assignments, children })),
    viaEnvironmentId: parent.environmentId,
    connectionPhase: environmentPresentations.connectionPhaseAtom,
    pendingRequests: orchestrationEnvironment.v2.pendingRequests,
    linkedPendingRequests: orchestrationEnvironment.v2.linkedPendingRequests,
  });
  const cards = useAtomValue(cardsAtom);
  if (cards.length === 0) return null;
  return (
    <section
      aria-label={gt("Solo requests")}
      className="flex max-h-[min(22rem,36dvh)] flex-col gap-1.5 overflow-y-auto overscroll-contain px-2.5 pt-2"
    >
      {cards.map((card) => (
        <SoloRequest
          key={JSON.stringify([card.thread.environmentId, card.thread.threadId, card.request.id])}
          parent={parent}
          card={card}
        />
      ))}
    </section>
  );
}

function SoloRequest({
  parent,
  card,
}: {
  readonly parent: ScopedThreadRef;
  readonly card: SoloRequestCard;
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
  const hasPermission = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const approve = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const answer = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const input = { threadId: thread.threadId, requestId: request.id };
  const send = async (run: () => ReturnType<typeof approve>) => {
    if (!hasPermission || sending) return;
    setSending(true);
    setError(null);
    const result = await run();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt("Couldn't send the response."));
    }
    setSending(false);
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
      aria-label={gt("{kind} from {title}", { kind: requestLabel, title: card.title })}
      className="flex shrink-0 min-w-0 flex-col gap-1.5 rounded-control border border-border bg-card px-2.5 py-2"
    >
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

      {card.state === "approval" ? (
        <>
          {card.approval.detail ? <RequestText text={card.approval.detail} command /> : null}
          {card.approval.files?.length ? (
            <RequestText text={card.approval.files.map((file) => file.path).join("\n")} command />
          ) : null}
          {card.approval.reason ? <RequestText text={card.approval.reason} /> : null}
          {warning ? <p className="text-caption text-warning-foreground">{warning}</p> : null}
          {available && hasPermission ? (
            <div className="flex min-w-0">
              <ComposerPendingApprovalActions
                designLabels
                requestId={request.id}
                isResponding={sending}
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
          disabled={sending || !available || !hasPermission}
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

      {card.linked ? (
        <p className="text-caption text-muted-foreground">
          <T>Connect to the Solo's machine to reply.</T>
        </p>
      ) : card.state === "loading" ? (
        <p className="text-caption text-muted-foreground">
          <T>Loading request…</T>
        </p>
      ) : card.state === "unavailable" ? (
        <p className="text-caption text-muted-foreground">
          <T>Open Solo to view this request.</T>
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
}: {
  readonly text: string;
  readonly command?: boolean;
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
          className={
            command
              ? "whitespace-pre-wrap rounded-control bg-muted px-2 py-1 font-mono text-caption wrap-anywhere"
              : "whitespace-pre-wrap text-meta text-foreground wrap-anywhere"
          }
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

function QuestionFields({
  question,
  disabled,
  canAnswer,
  onSubmit,
}: {
  readonly question: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly canAnswer: boolean;
  readonly onSubmit: (
    answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>,
  ) => void;
}) {
  const gt = useGT();
  const [drafts, setDrafts] = useState(() => seedUserInputDraftAnswers(question.questions, {}));
  const answers = buildPendingUserInputAnswers(question.questions, drafts);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {question.questions.map((item, index) => (
        <div key={item.id} className="flex min-w-0 flex-col gap-1.5">
          <RequestText text={item.question} />
          {canAnswer ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {item.options.map((option) => {
                  const value = option.value ?? option.label;
                  const selected = isPendingUserInputOptionSelected(item, drafts[item.id], value);
                  return (
                    <Button
                      key={value}
                      size="sm"
                      variant={selected ? "secondary" : "ghost"}
                      aria-pressed={selected}
                      aria-description={option.description}
                      disabled={disabled}

                      onClick={() =>
                        setDrafts((current) => ({
                          ...current,
                          [item.id]: togglePendingUserInputOptionSelection(
                            item,
                            current[item.id],
                            value,
                          ),
                        }))
                      }
                    >
                      {option.label}
                    </Button>
                  );
                })}
              </div>
              {item.allowCustomAnswer !== false ? (
                <Input
                  aria-label={gt("Custom answer for question {number}", { number: index + 1 })}
                  placeholder={gt("Type an answer")}
                  disabled={disabled}
                  value={drafts[item.id]?.customAnswer ?? ""}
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
      {canAnswer ? (
        <Button
          size="sm"
          className="self-start"
          disabled={disabled || answers === null}
          onClick={() => {
            if (answers !== null) onSubmit(answers);
          }}
        >
          <T>Send answer</T>
        </Button>
      ) : null}
    </div>
  );
}
