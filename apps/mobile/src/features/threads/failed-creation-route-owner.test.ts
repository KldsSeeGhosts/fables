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
