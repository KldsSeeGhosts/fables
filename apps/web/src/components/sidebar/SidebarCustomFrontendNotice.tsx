import { T, useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { customFrontendBranch, restoreBundledFrontend } from "~/state/customFrontend";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Shown while this desktop window runs a custom frontend, so a preview is never forgotten. */
export function SidebarCustomFrontendNotice() {
  const gt = useGT();
  // The desktop reloads the window whenever the frontend changes, so this never goes stale.
  const [branch] = useState(customFrontendBranch);
  const [restoring, setRestoring] = useState(false);
  if (branch === null) return null;

  return (
    <div className="mx-(--sidebar-row-content-inset) flex min-h-7 shrink-0 items-center gap-1 rounded-control bg-info/12 text-caption text-info-foreground">
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5">
              <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
              {/* Every locale puts the branch last, and branch names differ most at their end. */}
              <MiddleTruncate
                showTitle={false}
                value={branch ? gt`Previewing ${{ branch }}` : gt`Previewing a custom frontend`}
              />
            </span>
          }
        />
        <TooltipPopup side="top">
          {branch ? <div className="mb-1 break-all">{branch}</div> : null}
          <T>
            This window runs a frontend from a development server or build folder. The branch is the
            one it was started or built from.
          </T>
        </TooltipPopup>
      </Tooltip>
      <Button
        variant="info-tint"
        size="chip"
        disabled={restoring}
        className="mr-1"
        onClick={() => {
          setRestoring(true);
          void restoreBundledFrontend().finally(() => setRestoring(false));
        }}
      >
        <T>Restore</T>
      </Button>
    </div>
  );
}
