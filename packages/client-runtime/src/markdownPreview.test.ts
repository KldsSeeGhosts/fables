import { describe, expect, it } from "vite-plus/test";

import { markdownToPreview } from "./markdownPreview.ts";

describe("markdownToPreview", () => {
  it.each([
    ["The compact **Use reset** button…", "The compact Use reset button…"],
    ["[PR #93](https://github.com/KidsSeeGhosts/Fables/pull/93)", "PR #93"],
    ["Use `kidsseeghosts` and `my_module`.", "Use kidsseeghosts and my_module."],
    ["  ## Update\n\n   _Ready_\tto\nship.  ", "Update Ready to ship."],
    [
      "See https://github.com/KidsSeeGhosts/Fables, then <https://example.com/docs>.",
      "See github.com, then example.com.",
    ],
    ["Open [**the PR**][pull].\n\n[pull]: https://github.com/org/repo/pull/93", "Open the PR."],
    [
      "## **A [nested label](https://example.com/wiki/A_(B))** and ~~old~~",
      "A nested label and old",
    ],
  ])("converts %j to plain text", (markdown, expected) => {
    expect(markdownToPreview(markdown)).toBe(expected);
  });
});
