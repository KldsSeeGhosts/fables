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
  const draft = router.getStateForAction(
    router.getInitialState(options),
    CommonActions.navigate("Thread", { draft: { projectId: "project" } }),
    options,
  );
  if (!draft || draft.stale !== false) throw new Error("Draft route was not initialized");
  const draftRoute = draft.routes[draft.index]!;
  const input = { routeKey: draftRoute.key, environmentId: "env", threadId: "thread" };
  // Still a draft: Edit task must not replace it.
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: draft })).toBe(false);

  const submitted = router.getStateForAction(
    draft,
    CommonActions.setParams(submittedThreadParams("env", "thread")),
    options,
  );
  if (!submitted) throw new Error("Thread route was not submitted");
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
  const reused = router.getStateForAction(
    submitted,
    CommonActions.navigate("Thread", { environmentId: "env", threadId: "other" }),
    options,
  );
  expect(reused?.routes[reused.index]?.key).toBe(draftRoute.key);
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: reused! })).toBe(false);
  const replaced = router.getStateForAction(
    submitted,
    CommonActions.setParams({ draft: { projectId: "project" } }),
    options,
  );
  expect(failedCreationRouteIsCurrent({ ...input, focused: true, state: replaced! })).toBe(false);
});
