import type { Element, Root } from "hast";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, Fragment } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { renderHastWithIslands } from "./markdownIslands";

function paragraphTree(): Root {
  return {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        properties: {},
        children: [{ type: "text", value: "hello" }],
      },
    ],
  };
}

const staticOptions = {
  components: {},
  variant: "",
  isIsland: () => false,
  staticElement: (node: Element) => node,
} as const;

describe("renderHastWithIslands", () => {
  it("writes SVG attributes by their SVG names in static HTML", () => {
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "svg",
              properties: { viewBox: "0 0 1 1" },
              children: [
                {
                  type: "element",
                  tagName: "text",
                  properties: { fontSize: "700", strokeWidth: "2" },
                  children: [{ type: "text", value: "x" }],
                },
              ],
            },
          ],
        },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(Fragment, null, renderHastWithIslands(tree, staticOptions)),
    );
    expect(html).toContain('<text font-size="700" stroke-width="2">x</text>');
    expect(html).toContain('viewBox="0 0 1 1"');
  });

  it("reuses a tree's elements for an equal variant without walking its nodes again", () => {
    const tree = paragraphTree();
    const isIsland = vi.fn(() => false);
    const options = { ...staticOptions, variant: "same", isIsland };
    const first = renderHastWithIslands(tree, options);
    expect(isIsland).toHaveBeenCalled();

    const secondOptions = {
      ...options,
      isIsland: vi.fn(() => {
        throw new Error("cache miss");
      }),
    };
    expect(renderHastWithIslands(tree, secondOptions)).toBe(first);
    expect(secondOptions.isIsland).not.toHaveBeenCalled();
  });

  it("separates variants and bypasses reuse when caching is disabled", () => {
    const tree = paragraphTree();
    const first = renderHastWithIslands(tree, { ...staticOptions, variant: "one" });
    const second = renderHastWithIslands(tree, { ...staticOptions, variant: "two" });
    expect(second).not.toBe(first);

    const isIsland = vi.fn(() => false);
    const uncached = renderHastWithIslands(
      tree,
      { ...staticOptions, variant: "one", isIsland },
      false,
    );
    expect(uncached).not.toBe(first);
    expect(isIsland).toHaveBeenCalled();
  });
});
