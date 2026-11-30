/* oxlint-disable t3code/no-dot-separated-text -- the Duet dock uses the approved status and option description separators. */
import { useAtomValue } from "@effect/atom-react";
import { type CaptainId, type ScopedThreadRef } from "@t3tools/contracts";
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
import { BotIcon, ChevronRightIcon, MessageCircleQuestionIcon, ShieldIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { ComposerRequestCard, DUET_REQUEST_CLASS } from "../chat/ComposerRequestCard";
import { EnvironmentSubagentAvatar } from "../chat/V2LifecycleRow";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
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
  duet = false,
}: {
  readonly parent: ScopedThreadRef;
  readonly captainId: CaptainId;
  readonly duet?: boolean;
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
      className={cn(
        "flex max-h-[min(22rem,36dvh)] flex-col overflow-y-auto overscroll-contain",
        duet ? "mb-2 gap-2 p-0.5" : "gap-1.5 px-2.5 pt-2",
      )}
    >
      {cards.map((card) => {
        const key = JSON.stringify([
          card.thread.environmentId,
          card.thread.threadId,
          card.request?.id,
        ]);
        return card.state === "stream-unavailable" ? (
          <p key={key} role="status" className="px-2.5 py-1 text-caption text-muted-foreground">
            {gt("Couldn't load requests from {name}.", { name: card.title })}
          </p>
        ) : (
          <SoloRequest key={key} parent={parent} card={card} duet={duet} />
        );
      })}
    </section>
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
  const selection = useQuietThreadShell(duet ? thread : null)?.modelSelection;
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
        setError(failure instanceof Error ? failure.message : gt("Couldn't send the response."));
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
      aria-label={gt("{kind} from {title}", { kind: requestLabel, title: card.title })}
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
          <span
            aria-hidden
            className="grid size-5.5 shrink-0 place-items-center rounded-item bg-background inset-ring inset-ring-foreground/6"
          >
            {selection ? (
              <EnvironmentSubagentAvatar
                environmentId={thread.environmentId}
                providerInstanceId={selection.instanceId}
                plain
              />
            ) : (
              <BotIcon className="size-3.5 text-dim-foreground" />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {request.kind === "user_input" ? (
              <span className="text-meta text-muted-foreground">
                {gt("{name} asks", { name: card.title })}
              </span>
            ) : (
              <>
                <span className="min-w-0 truncate text-label text-foreground">{card.title}</span>
                <span className="text-meta text-muted-foreground">
                  {request.kind === "command" ? gt("wants to run a command") : requestLabel}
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

function QuestionFields({
  question,
  disabled,
  canAnswer,
  onSubmit,
  duet,
}: {
  readonly question: ThreadPendingUserInput;
  readonly disabled: boolean;
  readonly canAnswer: boolean;
  readonly duet: boolean;
  readonly onSubmit: (
    answers: NonNullable<ReturnType<typeof buildPendingUserInputAnswers>>,
  ) => void;
}) {
  const gt = useGT();
  const [drafts, setDrafts] = useState(() => seedUserInputDraftAnswers(question.questions, {}));
  const answers = buildPendingUserInputAnswers(question.questions, drafts);
  const single = question.questions.length === 1 ? question.questions[0] : undefined;
  const inlineSend = duet && single !== undefined && single.allowCustomAnswer !== false;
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
                {item.options.map((option, optionIndex) => {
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
                      tone={
                        selected || (!item.multiSelect && optionIndex === 0) ? "primary" : "soft"
                      }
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
              {duet && item.options.some((option) => option.description) ? (
                <p className="text-meta text-muted-foreground">
                  {item.options
                    .map((option) => option.description)
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ) : null}
              {item.allowCustomAnswer !== false ? (
                <SoloAnswerField
                  duet={duet}
                  aria-label={gt("Custom answer for question {number}", { number: index + 1 })}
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
    <Input {...props} placeholder={gt("Type an answer")} />
  );
}
