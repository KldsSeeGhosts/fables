import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-react-native";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";

export const REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL = msg("Remove queued message");

export interface ThreadQueueRowControls {
  readonly canDismiss: boolean;
  readonly canEdit: boolean;
  readonly canMoveDown: boolean;
  readonly canMoveUp: boolean;
  readonly canSend: boolean;
  readonly dismissAccessibilityLabel: string;
  readonly displayText: string;
  readonly isEditing: boolean;
}

export type QueuedRunMoveDirection = "down" | "up";

export function resolveThreadQueueRowControls(input: {
  readonly busy: boolean;
  readonly canPromoteToSteer: boolean;
  readonly canSendNow: boolean;
  /** Something else holds the composer, such as an open question. */
  readonly editBlocked?: boolean;
  readonly isEditing?: boolean;
  /** A guest's message keeps the guest's words; the owner can cancel it, not rewrite it. */
  readonly isGuestMessage?: boolean;
  /** Position in the queued list, when the caller renders the whole queue. */
  readonly queueIndex?: number;
  readonly queueCount?: number;
  readonly text: string;
}): ThreadQueueRowControls {
  const mutationEnabled = !input.busy;
  const isEditing = input.isEditing === true;
  const hasQueuePosition = input.queueIndex !== undefined && input.queueCount !== undefined;

  return {
    canDismiss: !input.busy,
    // Re-opening the row already in the composer would reload it and throw
    // away whatever has been typed since.
    canEdit:
      mutationEnabled && !isEditing && input.isGuestMessage !== true && input.editBlocked !== true,
    canMoveDown: mutationEnabled && hasQueuePosition && input.queueIndex! < input.queueCount! - 1,
    canMoveUp: mutationEnabled && hasQueuePosition && input.queueIndex! > 0,
    canSend: mutationEnabled && (input.canPromoteToSteer || input.canSendNow) && !isEditing,
    dismissAccessibilityLabel: REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL,
    // Editing and sending keep the original text so quoted citations stay linked.
    displayText: isAttachmentOnlyBootstrapPrompt(input.text)
      ? ""
      : assistantCitationsToPlainText(
          composerFileLinksToPlainText(
            replaceComposerContextReferences(input.text, (reference) => reference.label),
          ),
        ).trim(),
    isEditing,
  };
}

export function buildCancelQueuedRunCommand(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: RunId;
  readonly threadId: ThreadId;
}): {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly runId: RunId;
    readonly threadId: ThreadId;
  };
} {
  return {
    environmentId: input.environmentId,
    input: {
      runId: input.runId,
      threadId: input.threadId,
    },
  };
}

/**
 * One-step move in the queued list, as the server's reorder command takes it:
 * land before the neighbour above, or before the run after the one below
 * (null at the end). Returns null when the row cannot move that way.
 */
export function buildReorderQueuedRunCommand(input: {
  readonly direction: QueuedRunMoveDirection;
  readonly environmentId: EnvironmentId;
  readonly queuedRunIds: ReadonlyArray<RunId>;
  readonly runId: RunId;
  readonly threadId: ThreadId;
}): {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly beforeRunId: RunId | null;
    readonly runId: RunId;
    readonly threadId: ThreadId;
  };
} | null {
  const index = input.queuedRunIds.indexOf(input.runId);
  if (index < 0) return null;
  if (input.direction === "up") {
    if (index === 0) return null;
    return {
      environmentId: input.environmentId,
      input: {
        beforeRunId: input.queuedRunIds[index - 1]!,
        runId: input.runId,
        threadId: input.threadId,
      },
    };
  }
  if (index === input.queuedRunIds.length - 1) return null;
  return {
    environmentId: input.environmentId,
    input: {
      beforeRunId: input.queuedRunIds[index + 2] ?? null,
      runId: input.runId,
      threadId: input.threadId,
    },
  };
}
