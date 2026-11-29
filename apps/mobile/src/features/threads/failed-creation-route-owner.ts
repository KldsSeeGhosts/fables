interface RouteOwnerNavigationState {
  readonly routes: ReadonlyArray<{ readonly key: string; readonly params?: object | undefined }>;
}

function routeParam(params: object | undefined, name: "environmentId" | "threadId") {
  const value: unknown = params && name in params ? Reflect.get(params, name) : undefined;
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" ? first : null;
}

/**
 * Recovery resolves after a disk write; by then the user may have opened another screen or the
 * route may show another thread. Only the focused route still showing the failed thread may
 * replace itself with the restored draft.
 */
export function failedCreationRouteIsCurrent(input: {
  readonly focused: boolean;
  readonly state: RouteOwnerNavigationState | undefined;
  readonly routeKey: string;
  readonly environmentId: string;
  readonly threadId: string;
}): boolean {
  if (!input.focused) return false;
  const route = input.state?.routes.find((entry) => entry.key === input.routeKey);
  // Submitting in place keeps `draft: undefined` in the params; only a live draft owns the route.
  if (route === undefined || (route.params && Reflect.get(route.params, "draft"))) return false;
  return (
    routeParam(route.params, "environmentId") === input.environmentId &&
    routeParam(route.params, "threadId") === input.threadId
  );
}
