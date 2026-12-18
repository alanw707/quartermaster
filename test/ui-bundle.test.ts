import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { minifyCss } from "../src/serve/bundle-ui.ts";

test("the stylesheet is minified without changing a string, a selector or a value", () => {
  expect(minifyCss(`/* note */\n.a > .b ,\n.c:is(.d, .e)  {\n  content: " , ; { } ";\n  margin: calc(1px + 2px) 0;\n}\n@media (max-width: 60rem) {\n  .f { color: red; }\n}\n`))
    .toBe(`.a > .b,.c:is(.d,.e){content: " , ; { } ";margin: calc(1px + 2px) 0}@media (max-width: 60rem){.f{color: red}}`);
  expect(minifyCss(`a::after { content: "it's \\"quoted\\""; }`)).toBe(`a::after{content: "it's \\"quoted\\""}`);
});

test("the page's stylesheet keeps every rule as it shrinks", () => {
  const css = readFileSync(join(import.meta.dir, "..", "ui", "style.css"), "utf8");
  const minified = minifyCss(css);
  expect(minified.length).toBeLessThan(css.length * 0.85);
  const rules = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").split("{").length;
  expect(rules(minified)).toBe(rules(css));
});
