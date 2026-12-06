import { ChevronRightIcon } from "lucide-react";
import { createContext, use, type ComponentProps, type ReactNode } from "react";

import { cn } from "../../lib/utils";

/** True inside a Duet's Now tab, which draws its sections as one panel split by hairlines. */
export const DuetNowPanelContext = createContext(false);

/** A section title in the Now panel; hosted details sections share it so headings line up. */
export const DUET_SECTION_HEADING_CLASS =
  "mb-1.5 flex min-h-4 items-center justify-between gap-2 px-1 text-meta text-muted-foreground";

export function DuetProfileSection({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0">
      <div className={DUET_SECTION_HEADING_CLASS}>
        <h3>{title}</h3>
        {detail}
      </div>
      {children}
    </section>
  );
}

/** In the Now panel a card drops its fill and bleeds so row text lines up with section titles. */
export function DuetProfileCard({
  className,
  emphasis = false,
  ...props
}: ComponentProps<"div"> & {
  /** Keeps the fill in the Now panel, for the one action that has to stand out. */
  emphasis?: boolean;
}) {
  const flat = use(DuetNowPanelContext) && !emphasis;
  return (
    // A filled card clips its rows' hover to its own corners.
    <DuetNowPanelContext value={flat}>
      <div
        data-duet-profile-card={flat ? "flat" : ""}
        className={cn(
          "overflow-hidden rounded-2xl [--duet-card-line:color-mix(in_srgb,var(--foreground)_6%,transparent)]",
          flat ? "-mx-2" : "bg-(--duet-card)",
          className,
        )}
        {...props}
      />
    </DuetNowPanelContext>
  );
}

export function DuetProfileNote({ children, ...props }: ComponentProps<"p">) {
  return (
    <p className="px-3.5 py-3 text-meta leading-4.5 text-muted-foreground" {...props}>
      {children}
    </p>
  );
}

export function DuetProfileTile({
  children,
  size = "normal",
}: {
  children: ReactNode;
  size?: "small" | "normal" | "machine";
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-background text-muted-foreground ring-1 ring-(--duet-card-line) ring-inset",
        size === "small"
          ? "size-[22px] rounded-item"
          : size === "machine"
            ? "size-9 rounded-lg"
            : "size-8 rounded-composer-pill",
      )}
    >
      {children}
    </span>
  );
}

type ProfileRowProps = Omit<ComponentProps<"button">, "title" | "children"> & {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Right-aligned on the title line, such as a status. */
  titleDetail?: ReactNode;
  /** Right-aligned on the subtitle line, such as a time. */
  subtitleDetail?: ReactNode;
  detail?: ReactNode;
  className?: string;
  disabled?: boolean;
  current?: boolean;
  chevron?: boolean;
  separator?: boolean;
  ariaLabel?: string;
};

export function DuetProfileRow({
  icon,
  title,
  subtitle,
  titleDetail,
  subtitleDetail,
  detail,
  className,
  disabled = false,
  current = false,
  onClick,
  chevron,
  separator = true,
  ariaLabel,
  ...buttonProps
}: ProfileRowProps) {
  const showChevron = chevron ?? onClick !== undefined;
  const flat = use(DuetNowPanelContext);
  const rowClass = cn(
    "relative flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-start text-foreground",
    // A flat card has no edge to clip hover to, so each row keeps its own rounded fill.
    flat && "rounded-xl",
    (subtitle != null || subtitleDetail != null) && "min-h-14",
    separator &&
      "not-first:before:pointer-events-none not-first:before:absolute not-first:before:inset-x-3 not-first:before:top-0 not-first:before:h-px not-first:before:bg-(--duet-card-line)",
    className,
  );
  const content = (
    <>
      {icon != null ? (
        <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-label">{title}</span>
          {titleDetail != null ? (
            <span className="shrink-0 text-meta text-muted-foreground">{titleDetail}</span>
          ) : null}
        </span>
        {subtitle != null || subtitleDetail != null ? (
          <span className="mt-px flex min-h-4 min-w-0 items-center gap-2 text-meta leading-4 text-muted-foreground">
            <span className="min-w-0 flex-1">{subtitle}</span>
            {subtitleDetail}
          </span>
        ) : null}
      </span>
      {detail != null ? (
        <span className="shrink-0 text-meta text-muted-foreground">{detail}</span>
      ) : null}
      {showChevron ? (
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-dim-foreground rtl:rotate-180"
        />
      ) : null}
    </>
  );
  if (onClick === undefined) return <div className={rowClass}>{content}</div>;
  return (
    <button
      type="button"
      // oxlint-disable-next-line t3code/no-styled-raw-controls -- Profile rows fill the card and have inset focus and separators.
      className={cn(
        rowClass,
        "outline-none enabled:hover:bg-(--duet-card-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-45",
      )}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-current={current ? "page" : undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      {...buttonProps}
    >
      {content}
    </button>
  );
}

export type DuetProfileStatus =
  | "archived"
  | "unavailable"
  | "offline"
  | "quiet"
  | "working"
  | "approval"
  | "input"
  | "done"
  | "failed"
  | "stopped";

const STATUS_COLORS = {
  archived: ["bg-dim-foreground", "text-muted-foreground"],
  unavailable: ["bg-dim-foreground", "text-muted-foreground"],
  offline: ["bg-dim-foreground", "text-muted-foreground"],
  quiet: ["bg-dim-foreground", "text-muted-foreground"],
  stopped: ["bg-dim-foreground", "text-muted-foreground"],
  working: ["bg-(--duet-working,var(--primary))", "text-(--duet-working-text,var(--primary))"],
  approval: [
    "bg-(--duet-needs-input,var(--warning-foreground))",
    "text-(--duet-needs-input-text,var(--warning-foreground))",
  ],
  input: [
    "bg-(--duet-needs-input,var(--warning-foreground))",
    "text-(--duet-needs-input-text,var(--warning-foreground))",
  ],
  done: [
    "bg-(--duet-ready,var(--success-foreground))",
    "text-(--duet-ready-text,var(--success-foreground))",
  ],
  failed: ["bg-error-foreground", "text-error-foreground"],
} satisfies Record<DuetProfileStatus, [string, string]>;

export function duetStatusDotClass(status: DuetProfileStatus): string {
  return STATUS_COLORS[status][0];
}

export function DuetProfileStatusLine({
  status,
  children,
  muted = false,
}: {
  status: DuetProfileStatus;
  children: ReactNode;
  muted?: boolean;
}) {
  const [dot, label] = STATUS_COLORS[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-meta",
        muted ? "text-muted-foreground" : label,
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      {children}
    </span>
  );
}
