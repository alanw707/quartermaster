import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashFonts, minifyCss } from "../src/serve/bundle-ui.ts";
import { sandbox, serve } from "./harness.ts";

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

test("the stylesheet points at each font's content-hashed path, with no font data inside it (#36)", () => {
  const ui = join(import.meta.dir, "..", "ui");
  const font = readFileSync(join(ui, "fonts", "CascadiaMono.woff2"));
  const { css, fonts } = hashFonts(readFileSync(join(ui, "style.css"), "utf8"), ui);
  const [path] = Object.keys(fonts);
  expect(Object.keys(fonts)).toEqual([expect.stringMatching(/^fonts\/CascadiaMono-[0-9a-f]{12}\.woff2$/)]);
  expect(Buffer.from(fonts[path!]!, "base64").equals(font)).toBe(true);
  expect(css).toContain(`url("/${path}")`);
  expect(css).not.toContain("data:font");
  expect(css).not.toContain(font.subarray(0, 48).toString("base64"));
});

test("qm serve sends the font from its own path, as woff2 cached for good, and a stylesheet without it (#36)", async () => {
  const box = sandbox();
  const core = await serve(box);
  try {
    const style = await fetch(`${core.address}/style.css`);
    expect(style.headers.get("cache-control")).toBe("no-store");
    const css = await style.text();
    expect(css).not.toContain("data:font");
    // A budget, not the font check: the font inlined as base64 would add about 280 KB.
    expect(css.length).toBeLessThan(175_000);
    const path = /url\("(\/fonts\/CascadiaMono-[0-9a-f]{12}\.woff2)"\)/.exec(css)?.[1];
    expect(path).toBeDefined();
    const response = await fetch(core.address + path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("font/woff2");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.equals(readFileSync(join(import.meta.dir, "..", "ui", "fonts", "CascadiaMono.woff2")))).toBe(true);
    expect((await fetch(`${core.address}/fonts/CascadiaMono.woff2`)).status).toBe(404);
    // The page asks for it beside the stylesheet, so code text is not first drawn in a fallback and then swapped.
    const page = await (await fetch(core.open)).text();
    expect(page).toContain(`<link rel="preload" href="${path}" as="font" type="font/woff2" crossorigin />`);
    expect(page.indexOf(path!)).toBeLessThan(page.indexOf("</head>"));
  } finally {
    await core.stop();
    box.cleanup();
  }
}, 60_000);
