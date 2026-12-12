import type { OrchestrationV2Run, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

import * as CaptainService from "../captains/CaptainService.ts";
import * as CaptainStore from "../captains/CaptainStore.ts";
import { handleCaptainTurnEnd, type RolloverRun } from "../captains/captainRollover.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const RESEND_RETRY_INTERVAL = "5 seconds";
const HANDOFF_PENDING = "captain-handoff-pending" as const;
// Full NOTES fails identically on every retry; a notes edit or resolveHandoff resumes the drain.
const HANDOFF_NEEDS_NOTES_ROOM = "captain-handoff-needs-notes-room" as const;

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const captains = yield* CaptainService.CaptainService;
    const store = yield* CaptainStore.CaptainStore;
    const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const resendLock = yield* KeyedLock.make<ThreadId>();
    const delayedDrains = yield* FiberMap.make<ThreadId>();

    const drain = Effect.fn("CaptainRolloverWorker.drain")(
      function* (threadId: ThreadId, retryImmediately: boolean) {
        if (yield* store.hasUnresolvedCaptainHandoff(threadId)) {
          yield* captains.recoverCaptainHandoff(threadId);
          if (yield* store.hasUnresolvedCaptainHandoff(threadId)) {
            const job = yield* store.readCaptainHandoff(threadId);
            return yield* Effect.fail(
              job?.failureCode === "notes_full" ? HANDOFF_NEEDS_NOTES_ROOM : HANDOFF_PENDING,
            );
          }
        }
        for (const pending of yield* store.pendingRolloverResends(threadId)) {
          const send = threads.sendToThread(pending).pipe(
            Effect.asVoid,
            Effect.catchTags({
              ThreadManagementThreadNotFoundError: () => Effect.void,
              ThreadManagementProjectionLoadError: (cause) =>
                threads
                  .getThreadShell(threadId)
                  .pipe(
                    Effect.flatMap((shell) => (shell === null ? Effect.void : Effect.fail(cause))),
                  ),
            }),
          );
          yield* retryImmediately
            ? send.pipe(Effect.retry({ schedule: Schedule.exponential("100 millis"), times: 3 }))
            : send;
          yield* store.clearRolloverResend(pending.commandId);
        }
        yield* orchestrator.resumeCaptainQueue(threadId);
      },
      (effect, threadId) => resendLock.withLock(threadId, effect),
    );

    const drainOrSchedule = Effect.fn("CaptainRolloverWorker.drainOrSchedule")((
      threadId: ThreadId,
    ) => {
      const retryLater = drain(threadId, false).pipe(
        // oxlint-disable-next-line t3code/no-unbounded-retry -- durable resend rows must not be dropped; this per-thread fiber retries until the handoff resolves or shutdown interrupts it
        Effect.retry({
          schedule: Schedule.spaced(RESEND_RETRY_INTERVAL),
          while: (cause) => cause !== HANDOFF_NEEDS_NOTES_ROOM,
        }),
        Effect.catchIf(
          (cause) => cause === HANDOFF_NEEDS_NOTES_ROOM,
          () => Effect.void,
        ),
        Effect.delay(RESEND_RETRY_INTERVAL),
        FiberMap.run(delayedDrains, threadId, { onlyIfMissing: true }),
      );
      return drain(threadId, true).pipe(
        Effect.catch((cause) =>
          cause === HANDOFF_NEEDS_NOTES_ROOM
            ? Effect.void
            : (cause === HANDOFF_PENDING
                ? Effect.void
                : Effect.logWarning("Duet rollover resend remains pending.", { threadId, cause })
              ).pipe(Effect.andThen(retryLater)),
        ),
        Effect.asVoid,
      );
    });

    const getThreadRecords = Effect.fn("CaptainRolloverWorker.getThreadRecords")(function* (
      threadId: ThreadId,
      run: RolloverRun,
    ) {
      const records = yield* threads.getThreadRecords(
        threadId,
        ["messages", "turnItems", "providerThreads", "providerTurns", "subagents"],
        {
          messageIds: run.status === "failed" ? [run.userMessageId] : [],
          turnItemRunId: run.id,
          turnItemTypes: run.status === "failed" ? ["error", "compaction"] : [],
          turnItemStatuses: ["failed"],
          providerThreadIds: run.providerThreadId === null ? [] : [run.providerThreadId],
          providerTurnThreadIds: run.providerThreadId === null ? [] : [run.providerThreadId],
          latestProviderTurnUsageOnly: true,
          ...(run.status === "completed" ? { omitSettledSubagents: true } : { subagentIds: [] }),
        },
      );
      const latestCompletedCompactionAt =
        run.status === "completed" && run.providerThreadId !== null
          ? yield* store.latestCompletedCompactionAt(threadId, run.providerThreadId)
          : undefined;
      return { ...records, latestCompletedCompactionAt };
    });

    const onTerminal = Effect.fn("CaptainRolloverWorker.onTerminal")(
      function* (threadId: ThreadId, run: OrchestrationV2Run) {
        const result = yield* handleCaptainTurnEnd(
          {
            findCaptainPrimary: store.byThread,
            getThreadRecords,
            resetConversation: captains.resetConversation,
          },
          { threadId, run },
        );
        if (result._tag === "rolled-over") yield* drainOrSchedule(result.primaryThreadId);
      },
      (effect, threadId) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Duet automatic rollover failed.", { threadId, cause }),
          ),
        ),
    );

    yield* Effect.acquireRelease(commands.setCaptainTurnEndHandler(onTerminal), () =>
      commands.setCaptainTurnEndHandler(() => Effect.void),
    );
    const resumedHandoffs = yield* store.subscribeResumedHandoffs;
    yield* forkParked(Stream.runForEach(Stream.fromSubscription(resumedHandoffs), drainOrSchedule));
    yield* forkParked(
      Effect.gen(function* () {
        for (const row of yield* store.pendingCaptainHandoffs()) {
          yield* captains.recoverCaptainHandoff(row.primaryThreadId);
        }
        const resends = yield* store.pendingRolloverResends(undefined);
        const queued = yield* store.queuedThreadsWithResolvedHandoffs();
        yield* Effect.forEach(
          new Set([...resends, ...queued].map((row) => row.threadId)),
          drainOrSchedule,
          {
            concurrency: 4,
            discard: true,
          },
        );
      }).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Could not restore Duet rollover resends.", { cause }),
        ),
        // oxlint-disable-next-line t3code/no-unbounded-retry -- startup recovery must restore durable resends; it stops when storage answers or the service scope closes
        Effect.retry({ schedule: Schedule.spaced(RESEND_RETRY_INTERVAL) }),
      ),
    );
  }),
);
