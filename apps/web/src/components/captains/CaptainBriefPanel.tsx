import { useAtomValue } from "@effect/atom-react";
import {
  type Captain,
  type CaptainDocumentName,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { CaptainEditorDialog } from "./CaptainEditorDialog";
import { captainCommandError } from "./useCaptain";
import { useViewScope } from "../../hooks/useViewScope";

export function useCaptainProfile({
  captain,
  environmentId,
  threadId,
  onDelete,
}: {
  captain: Captain;
  environmentId: EnvironmentId;
  threadId?: ThreadId;
  onDelete: () => void;
}) {
  const gt = useGT();
  const canUpdate = useAtomValue(serverEnvironment.updateCaptain.permissionAtom(environmentId));
  const canArchive = useAtomValue(serverEnvironment.archiveCaptain.permissionAtom(environmentId));
  const canRestore = useAtomValue(serverEnvironment.unarchiveCaptain.permissionAtom(environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteCaptain.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateCaptain, { reportFailure: false });
  const archive = useAtomCommand(serverEnvironment.archiveCaptain, { reportFailure: false });
  const restore = useAtomCommand(serverEnvironment.unarchiveCaptain, { reportFailure: false });
  const deleteCaptain = useAtomCommand(serverEnvironment.deleteCaptain, { reportFailure: false });
  const { scope, isCurrent } = useViewScope(JSON.stringify([environmentId, captain.id, threadId]));
  const emptyState = () => ({
    scope,
    editing: null as {
      section: CaptainProfileSection;
      focus: CaptainProfileFocus | undefined;
    } | null,
    confirmDelete: false,
    pending: false,
    error: null as string | null,
    applied: null as Captain | null,
  });
  const [state, setState] = useState(emptyState);
  if (state.scope !== scope) setState(emptyState());
  const { editing, confirmDelete, pending, error, applied } = state;
  const updateState = (changes: Partial<Omit<typeof state, "scope">>) => {
    setState((currentState) =>
      currentState.scope === scope ? { ...currentState, ...changes } : currentState,
    );
  };
  const current = applied && applied.updatedAt > captain.updatedAt ? applied : captain;
  const archived = current.archivedAt !== null;

  const save = async (changes: {
    name?: Captain["name"];
    avatar?: Captain["avatar"];
    scopedProjectIds?: Captain["scopedProjectIds"];
    reportPolicy?: Captain["reportPolicy"];
  }) => {
    if (!isCurrent() || !canUpdate || pending) return null;
    updateState({ pending: true, error: null });
    const result = await update({ environmentId, input: { captainId: captain.id, ...changes } });
    if (!isCurrent()) return null;
    if (result._tag === "Failure") {
      const message = captainCommandError(result, gt`Could not update Duet.`);
      updateState({ pending: false, error: message });
      return message;
    }
    updateState({ pending: false, applied: result.value });
    return null;
  };

  const changeArchive = async () => {
    if (
      !isCurrent() ||
      pending ||
      current.kind === "chorus" ||
      !(archived ? canRestore : canArchive)
    )
      return;
    updateState({ pending: true, error: null });
    const result = await (archived ? restore : archive)({
      environmentId,
      input: { captainId: captain.id },
    });
    if (!isCurrent()) return;
    updateState(
      result._tag === "Failure"
        ? { pending: false, error: captainCommandError(result, gt`Could not update Duet.`) }
        : { pending: false, applied: result.value },
    );
  };

  const remove = async () => {
    if (!isCurrent() || !canDelete || pending || current.kind === "chorus") return;
    updateState({ pending: true, error: null });
    const result = await deleteCaptain({ environmentId, input: { captainId: captain.id } });
    if (!isCurrent()) return;
    if (result._tag === "Failure") {
      updateState({
        pending: false,
        error: captainCommandError(result, gt`Could not delete Duet.`),
      });
    } else {
      updateState({ pending: false });
      onDelete();
    }
  };

  return {
    captain,
    environmentId,
    current,
    archived,
    pending,
    error,
    editing,
    confirmDelete,
    canUpdate,
    canArchive: current.kind !== "chorus" && (archived ? canRestore : canArchive),
    canDelete: current.kind !== "chorus" && canDelete,
    save,
    isCurrent,
    changeArchive,
    remove,
    edit: (section: CaptainProfileSection = "profile", focus?: CaptainProfileFocus) =>
      updateState({ editing: { section, focus } }),
    stopEditing: () => updateState({ editing: null }),
    apply: (profile: Captain) => {
      updateState({ applied: profile, editing: null });
    },
    requestDelete: () => {
      updateState({ error: null, confirmDelete: true });
    },
    cancelDelete: () => {
      updateState({ error: null, confirmDelete: false });
    },
    dismissError: () => updateState({ error: null }),
  };
}

export type CaptainProfile = ReturnType<typeof useCaptainProfile>;

/** The Customize dialog's sections: who the Duet is, and what it keeps between conversations. */
export type CaptainProfileSection = "profile" | "memory";

/** Where the Memory section opens: one document's editor, or the memories list. */
export type CaptainProfileFocus = CaptainDocumentName | "memories" | "role";

/** The edit and delete dialogs that `useCaptainProfile` opens. */
export function CaptainProfileDialogs({ profile }: { profile: CaptainProfile }) {
  const environment = useEnvironment(profile.environmentId);
  const { captain, environmentId, error, pending } = profile;
  return (
    <>
      {profile.editing !== null ? (
        <CaptainEditorDialog
          captain={captain}
          initialSection={profile.editing.section}
          initialFocus={profile.editing.focus}
          destination={{ id: environmentId, label: environment?.label ?? environmentId }}
          onClose={profile.stopEditing}
          onSave={(_environmentId, saved) => profile.apply(saved)}
        />
      ) : null}
      {error !== null && !profile.confirmDelete && profile.editing === null ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) profile.dismissError();
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {profile.current.kind === "chorus" ? (
                  <T>Could not update Chorus</T>
                ) : (
                  <T>Could not update Duet</T>
                )}
              </AlertDialogTitle>
              <AlertDialogDescription>{error}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="secondary" onClick={profile.dismissError}>
                <T>Close</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
      {profile.confirmDelete ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) profile.cancelDelete();
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <T>Delete Duet?</T>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  This deletes the Duet, documents and memories. Its conversations and scheduled
                  tasks stay available.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error !== null ? (
              <p role="alert" className="text-body text-destructive-foreground">
                {error}
              </p>
            ) : null}
            <AlertDialogFooter>
              <Button variant="secondary" disabled={pending} onClick={profile.cancelDelete}>
                <T>Cancel</T>
              </Button>
              <Button
                variant="destructive"
                disabled={pending || !profile.canDelete}
                onClick={() => void profile.remove()}
              >
                <T>Delete Duet</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}
