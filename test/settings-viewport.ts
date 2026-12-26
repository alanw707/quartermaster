import { expect } from "bun:test";
import type { Page } from "playwright-core";

/** Check actual content with fixture data. The document can fit while #view scrolls sideways. */
export async function expectSettingsFit(page: Page) {
  const original = page.viewportSize()!;
  try {
    for (const width of [360, 410, 720, 960, 1180, 1360]) {
      await page.setViewportSize({ width, height: 820 });
      const layout = await page.locator("#view").evaluate(view => {
        const left = view.getBoundingClientRect().left;
        // Control rects include CSS zoom; clientWidth excludes it and the scrollbar.
        const right = left + view.clientWidth * view.getBoundingClientRect().width / view.offsetWidth;
        const outside = [...view.querySelectorAll("button, select, input, .value, .source")].filter(control => {
          const rect = control.getBoundingClientRect();
          return rect.width && (rect.right > right + 1 || rect.left < left - 1);
        }).map(control => control.getAttribute("aria-label") || control.textContent);
        return { overflow: view.scrollWidth - view.clientWidth, outside };
      });
      expect({ width, ...layout }).toEqual({ width, overflow: 0, outside: [] });
    }
  } finally {
    await page.setViewportSize(original);
  }
}
