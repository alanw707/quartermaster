/**
 * A reached budget's question in a live session (milestone twelve, ticket 03): which budget, what is
 * spent and what it leaves out (unknown prices), and two answers, as a permission prompt has: raise it
 * by an amount (the budget once more, to start with) or stop. New requests across the Session Tree wait
 * until it is answered; the decision comes back on the stream as `budget_decided` and shows as a line.
 */
import { useState } from "preact/hooks";
import { budgetAmount } from "../../src/budgets.ts";

export type BudgetQuestion = {
  text: string;
  scope: "session" | "tree" | "day" | "month";
  unit: string;
  notional?: true;
  limit: number;
  spent: number;
  suggested: number;
  next?: number;
  reserved?: number;
};

/** Answers the question; resolves to why the core refused, if it did. */
type Answering = (answer: { raise: number } | "stop") => Promise<string | undefined>;

export function BudgetPrompt({ question, waiting, answer }: { question: BudgetQuestion; waiting: boolean; answer: Answering }) {
  return (
    <div class="item meta prompt budget-prompt" data-scope={question.scope}>
      <pre>{question.text}</pre>
      {waiting && <Buttons question={question} answer={answer} />}
    </div>
  );
}

function Buttons({ question, answer }: { question: BudgetQuestion; answer: Answering }) {
  const [by, setBy] = useState(String(question.suggested));
  const [problem, setProblem] = useState<string>();
  const amount = Number(by);
  const whole = question.unit === "tokens" || question.unit === "requests";
  const proposed = question.limit + amount;
  const required = question.spent + (question.reserved ?? 0) + (question.next ?? 0);
  const valid = Number.isFinite(proposed) && amount > 0 && (!whole || Number.isSafeInteger(amount)) &&
    (question.next === undefined || proposed >= required);
  const send = async (given: { raise: number } | "stop") => setProblem(await answer(given));
  return (
    <div class="answer">
      <label>
        {"Raise by "}
        <input type="number" class="budget-raise" min={whole ? "1" : "0"} step={whole ? "1" : "any"} value={by} onInput={(e) => setBy((e.target as HTMLInputElement).value)} aria-label={`Raise by, in ${question.unit}`} />
        {` ${question.unit}`}
      </label>
      {question.next !== undefined && <span class="budget-total" aria-live="polite">
        {valid ? "New limit " + budgetAmount(proposed, question) : "Enter enough to cover " + budgetAmount(required, question) + " in total."}
      </span>}
      <button class="primary" disabled={!valid} onClick={() => send({ raise: amount })} title={valid ? `New budget: ${budgetAmount(question.limit + amount, question)}` : undefined}>
        Raise and go on
      </button>
      <button onClick={() => send("stop")}>Stop</button>
      {problem && <span class="problem">{problem}</span>}
    </div>
  );
}
