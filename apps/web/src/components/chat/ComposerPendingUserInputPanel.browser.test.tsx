import { type PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { type ReactNode, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PendingUserInput } from "../../session-logic";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

function panel(onToggleOption: (questionId: string, optionValue: string) => boolean) {
  return (
    <ComposerPendingUserInputPanel
      pendingUserInputs={[prompt]}
      cwd={undefined}
      threadRef={threadRef}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={onToggleOption}
      onDismiss={vi.fn()}
    />
  );
}

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        {control}
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);

it("picks an option with Alt+1 from the answer box while keeping bare digits typing", async () => {
  const onToggleOption = vi.fn(() => true);
  await using screen = await render(
    <>
      <button type="button" aria-label="Outside" />
      <div contentEditable data-testid="composer-editor" role="textbox" aria-label="Answer" />
      {panel(onToggleOption)}
    </>,
  );
  const optionCheckbox = screen.getByRole("checkbox", { name: /Incremental/ });
  await expect.element(optionCheckbox.getByText(/^1$/)).toBeVisible();

  screen.getByLabelText("Answer").element().focus();
  await expect.element(optionCheckbox.getByText(/^(?:⌥|Alt\+)1$/)).toBeVisible();

  await userEvent.keyboard("{Alt>}1{/Alt}");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("");

  await userEvent.keyboard("{Meta>}1{/Meta}{Alt>}{Shift>}1{/Shift}{/Alt}1");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("1");

  screen.getByLabelText("Outside").element().focus();
  await expect.element(optionCheckbox.getByText(/^1$/)).toBeVisible();
});

it.each<{ focus: string; html: string; nested?: boolean; typed: string; toggles: boolean }>([
  {
    focus: "a file editor",
    html: '<div data-focus contenteditable="true"></div>',
    typed: "1",
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus inside a shadow root toggles an option: $toggles",
  async ({ html, nested, typed, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        <div data-testid="shadow-host" />
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    let root = screen.getByTestId("shadow-host").element().attachShadow({ mode: "open" });
    if (nested)
      root = root.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
    root.innerHTML = html;
    const focused = root.querySelector<HTMLElement>("[data-focus]")!;
    focused.focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
    expect("value" in focused ? focused.value : focused.textContent).toBe(typed);
  },
);

it.each(["typed answer", "selected option"])("submits a Duet $0 explicitly", async (method) => {
  const submit = vi.fn<(answer: string) => void>();
  const singleChoicePrompt = {
    ...prompt,
    questions: prompt.questions.map((question) => ({ ...question, multiSelect: false })),
  };
  function DuetQuestion() {
    const [draft, setDraft] = useState<PendingUserInputDraftAnswer>({});
    const answer = draft.customAnswer?.trim() || draft.selectedOptionValues?.[0] || "";
    return (
      <ComposerPendingUserInputPanel
        duet={{
          captain: { name: "Ye", kind: "duet", avatar: { preset: "compass", color: "violet" } },
          onChangeAnswer: (_id, value) => setDraft({ customAnswer: value }),
        }}
        pendingUserInputs={[singleChoicePrompt]}
        cwd={undefined}
        threadRef={threadRef}
        respondingRequestIds={[]}
        answers={{ question: draft }}
        questionIndex={0}
        onToggleOption={(_id, value) => {
          setDraft({ selectedOptionValues: [value] });
          return true;
        }}
        onDismiss={vi.fn()}
        onWriteAnswer={vi.fn()}
        primaryAction={{
          questionIndex: 0,
          isLastQuestion: true,
          canAdvance: answer.length > 0,
          isComplete: answer.length > 0,
          isResponding: false,
        }}
        onSubmit={() => submit(answer)}
      />
    );
  }

  await using screen = await render(<DuetQuestion />);
  const question = screen.getByRole("article", { name: "Question from Ye" });
  const field = question.getByRole("textbox", { name: "Your answer" });
  const send = question.getByRole("button", { name: "Send", exact: true });
  await expect.element(send).toBeDisabled();
  if (method === "typed answer") {
    await field.fill("Wait until Monday");
    await expect.element(send).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledExactlyOnceWith("Wait until Monday");
  } else {
    await question.getByRole("radio", { name: "Incremental" }).click();
    expect(submit).not.toHaveBeenCalled();
    await question.getByRole("button", { name: "Answer", exact: true }).click();
    expect(submit).toHaveBeenCalledExactlyOnceWith("Incremental");
  }
});

it("holding a digit key toggles its option once", async () => {
  const onToggleOption = vi.fn();
  await using screen = await render(
    <>
      <button type="button" aria-label="Focused" />
      {panel(onToggleOption)}
    </>,
  );
  await expect.element(screen.getByText("Incremental")).toBeVisible();
  const focused = screen.getByLabelText("Focused").element();
  focused.focus();

  const consumed = [false, true, true].map(
    (repeat) =>
      !focused.dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", repeat, bubbles: true, cancelable: true }),
      ),
  );

  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(consumed).toEqual([true, true, true]);
});
