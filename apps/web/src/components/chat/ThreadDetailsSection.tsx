import { ChevronDownIcon } from "lucide-react";
import { type ComponentProps, type DragEvent, type ReactNode, type Ref, useId } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { Text } from "../ui/text";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

const cardOrderSchema = Schema.Array(Schema.String);
const DEFAULT_ORDER = ["Servers", "Automations", "Lineage", "Side chats"];
const DRAG_TYPE = "application/x-t3-details-card";

/** The workspace stays first; other sections remember their collapse state and drag order. */
export function ThreadDetailsSection({
  title,
  children,
  contentRef,
  summary,
  action,
  variant = "card",
  flat = false,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  title: string;
  contentRef?: Ref<HTMLDivElement>;
  summary?: ReactNode;
  action?: ReactNode;
  variant?: "card" | "workspace" | "usage" | "profile" | "static";
  /** The details pane's grouped look: a title above one rounded group of rows. */
  flat?: boolean;
}) {
  const contentId = useId();
  const [isCollapsed, setCollapsed] = useLocalStorage(
    "thread-details:collapsed:" + title,
    false,
    Schema.Boolean,
  );
  const [order, setOrder] = useLocalStorage(
    "thread-details:card-order",
    DEFAULT_ORDER,
    cardOrderSchema,
  );
  const sortable = variant === "card";
  const sortHandlers = sortable
    ? {
        style: { order: Math.max(0, order.indexOf(title)) + 1 },
        onDragOver: (event: DragEvent<HTMLElement>) => {
          if (event.dataTransfer.types.includes(DRAG_TYPE)) event.preventDefault();
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          const source = event.dataTransfer.getData(DRAG_TYPE);
          if (!DEFAULT_ORDER.includes(source) || source === title) return;
          event.preventDefault();
          const next = [...new Set([...order, ...DEFAULT_ORDER])].filter((item) => item !== source);
          next.splice(Math.max(0, next.indexOf(title)), 0, source);
          setOrder(next);
        },
      }
    : {};
  const dragHandle = sortable
    ? {
        draggable: true,
        onDragStart: (event: DragEvent<HTMLElement>) => {
          event.dataTransfer.setData(DRAG_TYPE, title);
          event.dataTransfer.effectAllowed = "move";
        },
      }
    : {};
  if (flat && variant !== "usage") {
    const collapsed = sortable && isCollapsed;
    const heading = (
      <Text variant="meta" emphasis tone="inherit" render={<h3 />}>
        {title}
      </Text>
    );
    const summaryText = summary ? (
      <span className="ms-auto truncate text-caption tabular-nums">{summary}</span>
    ) : null;
    return (
      <section {...props} {...sortHandlers} aria-label={title} data-details-group="">
        <div
          className="flex min-h-7 items-center gap-1 ps-3.5 text-muted-foreground"
          {...dragHandle}
        >
          {sortable ? (
            <ThreadDetailsControl
              part="heading"
              className="group/heading min-h-7"
              aria-expanded={!collapsed}
              aria-controls={contentId}
              onClick={() => setCollapsed(!isCollapsed)}
            >
              {heading}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "-ms-1 size-3.5 shrink-0 opacity-0 transition-[opacity,rotate] group-hover/heading:opacity-100 group-focus-visible/heading:opacity-100 motion-reduce:transition-none",
                  collapsed && "-rotate-90 opacity-100",
                )}
              />
              {summaryText}
            </ThreadDetailsControl>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {heading}
              {summaryText}
            </div>
          )}
          {action ? <span className="flex shrink-0 pe-1">{action}</span> : null}
        </div>
        {children == null ? null : (
          <div
            id={contentId}
            ref={contentRef}
            hidden={collapsed}
            className="flex flex-col rounded-2xl bg-(--details-group-fill,var(--card)) p-1 inset-ring inset-ring-(--details-group-rim,var(--border)) empty:hidden"
          >
            {children}
          </div>
        )}
      </section>
    );
  }
  const card = variant === "card";
  const profile = variant === "profile";
  const tray = card || variant === "static";
  return (
    <section
      {...props}
      {...sortHandlers}
      aria-label={title}
      className={cn(
        tray && "surface-tray rounded-pane p-1",
        profile && "border-t border-border/60 pt-2",
        variant === "usage" && "contents",
      )}
    >
      {card ? (
        <div
          className={cn("flex h-7 items-center gap-1 ps-3", action ? "pe-0" : "pe-1")}
          {...dragHandle}
        >
          <ThreadDetailsControl
            part="heading"
            aria-expanded={!isCollapsed}
            aria-controls={contentId}
            onClick={() => setCollapsed(!isCollapsed)}
          >
            <span className="shrink-0">{title}</span>
            {summary ? (
              <span className="ms-auto truncate text-caption text-muted-foreground">{summary}</span>
            ) : null}
          </ThreadDetailsControl>
          {action}
        </div>
      ) : variant === "static" ? (
        <h3 className="flex h-7 items-center ps-3 text-label text-muted-foreground">{title}</h3>
      ) : profile ? (
        <div className="flex min-h-7 items-center gap-2 px-2 text-caption text-muted-foreground">
          <h3 className="shrink-0">{title}</h3>
          <span className="ms-auto truncate">{summary}</span>
          {action}
        </div>
      ) : null}
      {/* A card with only a heading (Lineage keeping its menu) draws no empty tray. */}
      {children == null ? null : (
        <div
          id={contentId}
          ref={contentRef}
          hidden={card && isCollapsed}
          className={cn(
            variant === "usage" ? "contents" : "flex flex-col",
            tray && "surface-composer rounded-lg p-0.5",
            card && "empty:hidden",
            card && isCollapsed && "hidden",
          )}
        >
          {children}
        </div>
      )}
    </section>
  );
}
