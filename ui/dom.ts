/** Small helpers for building the page from data. Text is always set as text, never as HTML. */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

/** A link that runs `action` instead of navigating. */
export function link(text: string, action: () => void): HTMLAnchorElement {
  const a = el("a", { href: "#" }, text);
  a.addEventListener("click", (event) => {
    event.preventDefault();
    action();
  });
  return a;
}

/** A table with a header row. `numeric` columns are right-aligned. */
export function table(
  headings: string[],
  rows: (Node | string)[][],
  options: { id?: string; numeric?: number[] } = {},
): HTMLTableElement {
  const numeric = new Set(options.numeric ?? []);
  const cell = (tag: "th" | "td", content: Node | string, i: number) => el(tag, numeric.has(i) ? { class: "num" } : {}, content);
  return el(
    "table",
    options.id ? { id: options.id } : {},
    el("thead", {}, el("tr", {}, ...headings.map((h, i) => cell("th", h, i)))),
    el("tbody", {}, ...rows.map((row) => el("tr", {}, ...row.map((c, i) => cell("td", c, i))))),
  );
}
