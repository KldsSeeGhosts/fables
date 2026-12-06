import { expect, it } from "vite-plus/test";

import { splashCanHide } from "./home-launch-splash";

const launched = {
  preferencesReady: true,
  shellCachesRead: true,
  firstUsableHostReady: false,
  homeRowsPending: false,
  waitEnded: false,
};

it.each([
  {
    name: "hides when the cached shells are read and no rows wait for layout",
    input: launched,
    hides: true,
  },
  {
    name: "hides after the first usable host is ready",
    input: { ...launched, shellCachesRead: false, firstUsableHostReady: true },
    hides: true,
  },
  {
    name: "stops waiting for rows at the limit",
    input: { ...launched, homeRowsPending: true, waitEnded: true },
    hides: true,
  },
])("the launch splash $name", ({ input, hides }) => {
  expect(splashCanHide(input)).toBe(hides);
});
