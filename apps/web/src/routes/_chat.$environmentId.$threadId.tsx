import { createFileRoute } from "@tanstack/react-router";

export interface ThreadRouteSearch {
  /** A pending request to show first, from a link such as Needs you. */
  readonly request?: string;
}

// The _chat layout owns ChatView so draft promotion keeps it mounted.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (raw: Record<string, unknown>): ThreadRouteSearch =>
    typeof raw.request === "string" && raw.request.length > 0 ? { request: raw.request } : {},
  component: () => null,
});
