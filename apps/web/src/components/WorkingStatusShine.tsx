import type { ReactNode } from "react";

import { isDuetShellEnabled } from "~/hooks/duetShell";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";

/** "Working" text with a highlight sweep in the Duet shell. */
export function WorkingStatusShine({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const duet = isDuetShellEnabled();
  if (!duet) return <span className={className}>{children}</span>;
  return (
    <span ref={observeVisibleAnimation} className={cn("working-status-shine", className)}>
      {children}
    </span>
  );
}
