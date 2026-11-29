import { expect, it } from "vite-plus/test";
import { failedCreationRouteIsCurrent } from "./failed-creation-route-owner";

const owner = { routeKey: "Thread-1", environmentId: "environment-1", threadId: "thread-1" };
const showing = (params: object) => ({ routes: [{ key: "Home" }, { key: "Thread-1", params }] });

it("lets the focused route that still shows the failed thread open the restored draft", () => {
  expect(
    failedCreationRouteIsCurrent({
      ...owner,
      focused: true,
      state: showing({ environmentId: "environment-1", threadId: "thread-1" }),
    }),
  ).toBe(true);
});

it("leaves navigation alone once the user has moved on", () => {
  const thread = { environmentId: "environment-1", threadId: "thread-1" };
  // Another screen was pushed over the thread.
  expect(failedCreationRouteIsCurrent({ ...owner, focused: false, state: showing(thread) })).toBe(
    false,
  );
  // The same route now shows a different thread.
  expect(
    failedCreationRouteIsCurrent({
      ...owner,
      focused: true,
      state: showing({ ...thread, threadId: "thread-2" }),
    }),
  ).toBe(false);
  // The route already became a draft, or is gone.
  expect(
    failedCreationRouteIsCurrent({ ...owner, focused: true, state: showing({ draft: {} }) }),
  ).toBe(false);
  expect(
    failedCreationRouteIsCurrent({ ...owner, focused: true, state: { routes: [{ key: "Home" }] } }),
  ).toBe(false);
});

it("accepts the route New Task submitted in place, as the real StackRouter keeps it", async () => {
  const { createRequire } = await import("node:module");
  const requireNavigation = createRequire(
    createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
  );
  const { StackRouter, CommonActions } = requireNavigation(
    "@react-navigation/routers",
  ) as typeof import("@react-navigation/native");
  const { submittedThreadParams } = await import("./thread-route-state");
  const router = StackRouter({});
  const options = { routeNames: ["Home", "Thread"], routeParamList: {}, routeGetIdList: {} };
  type State = ReturnType<typeof router.getInitialState>;
  const step = (state: State, action: Parameters<typeof router.getStateForAction>[1]): State => {
    const next = router.getStateForAction(state, action, options);
    if (!next || next.stale !== false) throw new Error(`${action.type} did not apply`);
    return next;
  };
  const draft = step(
    router.getInitialState(options),
    CommonActions.navigate("Thread", { draft: { projectId: "project" } }),
  );
  const draftRoute = draft.routes[draft.index]!;
  const input = { routeKey: draftRoute.key, environmentId: "env", threadId: "thread" };
  // Still a draft: Edit task must not replace it.
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: draft })).toBe(false);

  const submitted = step(draft, CommonActions.setParams(submittedThreadParams("env", "thread")));
  expect(submitted.routes[submitted.index]!.params).toEqual({
    draft: undefined,
    environmentId: "env",
    threadId: "thread",
  });
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: submitted })).toBe(true);
  expect(failedCreationRouteIsCurrent({ ...input, focused: false, state: submitted })).toBe(false);
  expect(
    failedCreationRouteIsCurrent({ ...input, threadId: "other", focused: true, state: submitted }),
  ).toBe(false);
  // Opening another thread reuses this route, which then shows that thread.
  const reused = step(
    submitted,
    CommonActions.navigate("Thread", { environmentId: "env", threadId: "other" }),
  );
  expect(reused.routes[reused.index]!.key).toBe(draftRoute.key);
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: reused })).toBe(false);
  const replaced = step(submitted, CommonActions.setParams({ draft: { projectId: "project" } }));
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: replaced })).toBe(false);
});
