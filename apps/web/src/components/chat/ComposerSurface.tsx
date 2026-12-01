/* oxlint-disable t3code/no-styled-raw-controls -- the composer owns the Duet dock controls. */
import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/** Notices and the context row share the composer tray. */
function Shell({
  contextRow = false,
  duet = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextRow?: boolean; duet?: boolean }) {
  return (
    <div
      // Theme CSS styles the visible card through this documented hook.
      data-slot="composer-host"
      data-context-row={contextRow || undefined}
      data-duet-composer={duet || undefined}
      className={cn(
        "@container/composer-surface group/composer-surface relative isolate mx-auto flex w-full flex-col border-0!",
        duet
          ? "rounded-(--duet-composer-radius)"
          : "max-w-(--chat-composer-max-width) rounded-2xl surface-tray after:pointer-events-none after:absolute after:inset-0 after:z-20 after:rounded-[inherit] after:border after:border-(--tray-stroke)",
        "[--chat-composer-surface:var(--popover)] [--chat-composer-outline:var(--tray-stroke)]",
        className,
      )}
      {...props}
    />
  );
}

function Host({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("relative z-10 w-full rounded-[inherit]", className)} {...props} />;
}

/**
 * The message surface sits flush in the tray, so it inherits the tray's corners through its
 * wrappers, including corners a theme sets on the card.
 */
function Main({ className, duet = false, ...props }: ComponentProps<"div"> & { duet?: boolean }) {
  return (
    <div
      data-chat-composer-main-surface="true"
      className={cn(
        "group relative z-10 rounded-[inherit]",
        duet
          ? "min-h-13 border border-(--duet-panel-border,var(--border)) bg-(--duet-composer-fill,var(--background)) shadow-(--duet-panel-shadow) focus-within:border-(--duet-composer-focus)"
          : "surface-composer",
        className,
      )}
      {...props}
    />
  );
}

/** A row under the card (environment, worktree, branch); page-coloured glass hides the timeline scrolling behind it. */
function ContextStrip({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-tray-row"
      // 8px on the right, so a trailing chip's hover fill ends on the send pill's edge; 5px on
      // the left, so the first chip's icon (after its 1px border and 8px padding) sits on the text line.
      className={cn(
        "group/composer-context relative flex h-7.5 min-w-0 items-center gap-1 ps-1.25 pe-2 py-1 text-meta text-muted-foreground",
        "in-data-duet-conversation:px-2.5 in-data-duet-conversation:@max-lg/composer-surface:h-auto in-data-duet-conversation:@max-lg/composer-surface:flex-wrap in-data-duet-conversation:@max-lg/composer-surface:gap-y-0",
        className,
      )}
      {...props}
    />
  );
}

function RoundButton({
  tone = "quiet",
  className,
  ...props
}: ComponentProps<"button"> & { tone?: "quiet" | "soft" | "primary" }) {
  return (
    <button
      type="button"
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-full outline-none enabled:cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        tone === "quiet" &&
          "text-muted-foreground enabled:hover:bg-(--duet-card) enabled:hover:text-foreground",
        tone === "soft" &&
          "bg-(--duet-card) text-dim-foreground enabled:hover:bg-(--duet-card-hover)",
        tone === "primary" &&
          "bg-primary text-primary-foreground enabled:hover:bg-(--message-action-hover,var(--primary))",
        className,
      )}
      {...props}
    />
  );
}

export const ComposerSurface = { Shell, Host, Main, ContextStrip, RoundButton };
