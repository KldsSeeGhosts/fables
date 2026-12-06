import { type ComponentProps, type ReactNode, type Ref, useId } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { DUET_SECTION_HEADING_CLASS } from "../captains/DuetProfileCards";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

const cardOrderSchema = Schema.Array(Schema.String);
const DEFAULT_ORDER = ["Servers", "Automations", "Lineage", "Side chats"];

/** The workspace stays first; other cards remember their collapse state and drag order. */
export function ThreadDetailsSection({
  title,
  children,
  contentRef,
  summary,
  action,
  variant = "card",
  flat = false,
  hosted = false,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  title: string;
  contentRef?: Ref<HTMLDivElement>;
  summary?: ReactNode;
  action?: ReactNode;
  variant?: "card" | "workspace" | "usage" | "profile" | "static";
  /** Draws a framed section as one card, heading inside, with no tray around it. */
  flat?: boolean;
  /**
   * In a Duet sidebar's Now panel: a titled block in the panel's own order, with no tray and
   * no drag handle. It still collapses.
   */
  hosted?: boolean;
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
  const card = variant === "card";
  const profile = variant === "profile";
  const framed = card || variant === "static";
  const tray = framed && !hosted;
  // Sorting only means something among the cards of the canvas's own details card.
  const sortable = card && !hosted;
  return (
    <section
      {...props}
      aria-label={title}
      data-thread-details-card={tray ? (flat ? "flat" : "") : undefined}
      data-thread-details-hosted={framed && hosted ? "" : undefined}
      className={cn(
        tray && (flat ? "surface-composer rounded-pane p-0.5" : "surface-tray rounded-pane p-1"),
        profile && "border-t border-border/60 pt-2",
        variant === "usage" && "contents",
      )}
      style={sortable ? { order: Math.max(0, order.indexOf(title)) + 1 } : undefined}
      onDragOver={
        sortable
          ? (event) => {
              if (event.dataTransfer.types.includes("application/x-t3-details-card"))
                event.preventDefault();
            }
          : undefined
      }
      onDrop={
        sortable
          ? (event) => {
              const source = event.dataTransfer.getData("application/x-t3-details-card");
              if (!DEFAULT_ORDER.includes(source) || source === title) return;
              event.preventDefault();
              const next = [...new Set([...order, ...DEFAULT_ORDER])].filter(
                (item) => item !== source,
              );
              next.splice(Math.max(0, next.indexOf(title)), 0, source);
              setOrder(next);
            }
          : undefined
      }
    >
      {card && hosted ? (
        <div className={cn(DUET_SECTION_HEADING_CLASS, "min-h-6")}>
          <h3 className="flex min-w-0 flex-1">
            <button
              type="button"
              // oxlint-disable-next-line t3code/no-styled-raw-controls -- A collapsible section title sized to the Now panel's other titles.
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              aria-expanded={!isCollapsed}
              aria-controls={contentId}
              onClick={() => setCollapsed(!isCollapsed)}
            >
              <span className="shrink-0">{title}</span>
              {summary ? <span className="ms-auto truncate">{summary}</span> : null}
            </button>
          </h3>
          {action}
        </div>
      ) : variant === "static" && hosted ? (
        <div className={DUET_SECTION_HEADING_CLASS}>
          <h3>{title}</h3>
        </div>
      ) : card ? (
        <div
          className={cn("flex h-7 items-center gap-1 ps-3", action ? "pe-0" : "pe-1")}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData("application/x-t3-details-card", title);
            event.dataTransfer.effectAllowed = "move";
          }}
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
            tray && !flat && "surface-composer rounded-lg p-0.5",
            // Rows keep their own padding, so they bleed to line their text up with the title.
            framed && hosted && "-mx-1.5",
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
