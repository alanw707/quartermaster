import {sub} from './sub.mjs';
sub('test/ui-project.test.ts','  const outside = group(plain);',`  // Revealing actions must not push the branch or the sessions below it down.
  const heading = tree.locator(".folder-head");
  const actions = heading.locator(".sidebar-edit");
  const geometry = () => tree.evaluate(folder => [".folder-head", ".folder-git", ".session-item"].map(selector => {
    const { top, height } = folder.querySelector(selector)!.getBoundingClientRect();
    return { top, height };
  }));
  await page.mouse.move(600, 300);
  const resting = await geometry();
  await heading.hover();
  expect(await actions.first().evaluate(button => getComputedStyle(button).opacity)).toBe("1");
  expect(await geometry()).toEqual(resting);
  await page.mouse.move(600, 300);
  expect(await geometry()).toEqual(resting);
  await actions.first().focus();
  expect(await geometry()).toEqual(resting);

  const outside = group(plain);`);
