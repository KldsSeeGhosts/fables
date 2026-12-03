import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { PullRequestFiltersMenu } from "./PullRequestListFilters";

import "~/index.css";

describe("PullRequestFiltersMenu keyboard focus", () => {
  it("focuses Author and Labels search inputs when opened from the keyboard", async () => {
    const onFilters = vi.fn();
    const Icon = () => null;
    await using screen = await render(
      <PullRequestFiltersMenu
        state="open"
        stateOptions={[{ value: "open", label: "Open", Icon }]}
        onState={() => {}}
        involvement="all"
        involvementOptions={[{ value: "all", label: "All", Icon }]}
        onInvolvement={() => {}}
        filters={{}}
        onFilters={onFilters}
        authorOptions={[
          { actor: { login: "alice", name: null, avatarUrl: null }, count: 1, mergedCount: 0 },
          { actor: { login: "julius", name: null, avatarUrl: null }, count: 2, mergedCount: 2 },
        ]}
        labelOptions={[
          { name: "bug", color: "d73a4a", count: 3 },
          { name: "docs", color: "0075ca", count: 1 },
        ]}
        optionScope={[]}
        server={undefined}
        serverOptions={[]}
        onServer={() => {}}
        projects={[]}
        projectId={undefined}
        projectEnvironmentId={undefined}
        unavailable={new Map()}
        onProject={() => {}}
      />,
      { router: false },
    );

    const filtersButton = screen.getByRole("button", { name: "Filters" });
    filtersButton.element().focus();
    await expect.element(filtersButton).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");

    const authorTrigger = page.getByRole("menuitem", { name: /Author/ });
    const labelsTrigger = page.getByRole("menuitem", { name: /Labels/ });
    await expect.element(authorTrigger).toBeVisible();

    await expect.element(page.getByRole("menuitem", { name: /^State/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(authorTrigger).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");

    const authorSearch = page.getByPlaceholder("Search authors");
    await expect.element(authorSearch).toHaveFocus();

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(authorTrigger).toHaveAttribute("aria-expanded", "false");
    await expect.element(authorTrigger).toHaveFocus();
    await expect.element(page.getByRole("dialog", { name: /Author/ })).not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(authorSearch).toHaveFocus();
    await userEvent.keyboard("jul");
    await expect.element(page.getByRole("menuitemradio", { name: /julius/ })).toBeVisible();
    await expect
      .element(page.getByRole("menuitemradio", { name: /alice/ }))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowLeft}");
    await vi.waitFor(() => {
      expect((authorSearch.element() as HTMLInputElement).selectionStart).toBe(2);
    });

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await vi.waitFor(() => {
      expect(onFilters).toHaveBeenLastCalledWith({ author: "julius" });
    });

    await userEvent.keyboard("{Escape}");
    await expect.element(authorTrigger).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(labelsTrigger).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    const labelsSearch = page.getByPlaceholder("Search labels");
    await expect.element(labelsSearch).toHaveFocus();
    await userEvent.keyboard("docs");
    await expect.element(page.getByRole("menuitemcheckbox", { name: /docs/ })).toBeVisible();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: /bug/ }))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowDown}{Enter}");
    await vi.waitFor(() => {
      expect(onFilters).toHaveBeenLastCalledWith({ labels: [["docs"]] });
    });

    await userEvent.keyboard("{Escape}");
    await expect.element(labelsTrigger).toHaveFocus();
  });
});
