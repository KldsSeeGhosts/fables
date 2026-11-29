import { useAtomValue } from "@effect/atom-react";
import type { TerminalSessionState } from "@t3tools/client-runtime/state/terminal";
import type { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { formatBytes } from "~/lib/formatBytes";

/** A persistent line above a terminal whose server skipped output to keep up. */
export function TerminalOutputIncompleteNotice({
  sessionAtom,
}: {
  sessionAtom: Atom.Atom<TerminalSessionState>;
}) {
  const gt = useGT();
  // Selected so output chunks, which keep the same notice, never re-render this.
  const notice = useAtomValue(sessionAtom, (session) => session.outputIncomplete);
  const [dismissedId, setDismissedId] = useState<number | null>(null);
  if (notice === null || notice.id === dismissedId) return null;
  return (
    <Alert variant="warning" density="strip" edge="bottom" role="status">
      <TriangleAlertIcon />
      <AlertDescription>
        {notice.skippedBytes > 0 && !notice.hasUncountedOutput
          ? gt("Skipped {size} of output to keep up", {
              size: formatBytes(notice.skippedBytes),
            })
          : gt("Some output may be missing because the terminal fell behind")}
      </AlertDescription>
      <AlertAction>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Dismiss")}
          onClick={() => setDismissedId(notice.id)}
        >
          <XIcon />
        </Button>
      </AlertAction>
    </Alert>
  );
}
