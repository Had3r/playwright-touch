import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright-core';
import { findOverflow, findSmallTargets } from '../src/index.ts';

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
});
after(() => browser.close());

const phone = async (html: string): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.setContent(
    `<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0">${html}`,
  );
  return page;
};

test('a page that fits has nothing to report', async () => {
  const page = await phone('<p>short</p><div style="width:100%;height:40px;background:#ccd"></div>');
  assert.deepEqual(await findOverflow(page), []);
});

test('a carousel scrolls inside itself and does not count', async () => {
  const page = await phone(
    '<div id="carousel" style="display:flex;overflow-x:auto"><div style="flex:0 0 300px;height:80px"></div><div style="flex:0 0 300px;height:80px"></div></div>',
  );
  assert.deepEqual(await findOverflow(page), []);
});

test('a block wider than the screen is named, once, with how far it sticks out', async () => {
  const page = await phone(
    '<section id="wide" class="card big" style="width:400px;height:40px"><span style="display:block;width:400px;height:10px"></span></section><p>fine</p>',
  );
  assert.deepEqual(await findOverflow(page), [{ element: 'section#wide.card.big', by: 80, width: 400 }]);
});

test('a long word that cannot wrap is found too', async () => {
  const page = await phone(
    '<p id="word" style="margin:0">' + 'averyveryverylongwordthatdoesnotwrap'.repeat(3) + '</p>',
  );
  const found = await findOverflow(page);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0]!.element, 'p#word');
  assert.ok(found[0]!.by > 100, `the text spills ${found[0]!.by} px past the edge`);
});

const icon = (id: string, style = '') =>
  `<button id="${id}" aria-label="${id}" style="width:16px;height:16px;padding:0;border:0;${style}"></button>`;

test('small buttons packed together are named, smallest first', async () => {
  const page = await phone(
    `<div style="display:flex;gap:4px;padding:40px">${icon('close')}${icon('share')}</div>
     <a id="more" href="#" style="display:block;margin:60px 40px;width:120px;height:20px">More offers</a>
     <button id="cta" style="display:block;margin:40px;width:200px;height:48px">Apply</button>`,
  );
  assert.deepEqual(await findSmallTargets(page), [
    { element: 'button#close', text: 'close', width: 16, height: 16 },
    { element: 'button#share', text: 'share', width: 16, height: 16 },
  ]);
  // Asked for the size Apple recommends, the low link is too small as well, but it has that much room to itself.
  const strict = await findSmallTargets(page, { min: 44 });
  assert.deepEqual(
    strict.map((one) => one.element),
    ['button#close', 'button#share'],
  );
  await page.close();
});

test('a small target with room around it passes, and so does a link inside a sentence', async () => {
  const page = await phone(
    `<div style="padding:60px">${icon('alone')}</div>
     <p style="font-size:14px;line-height:18px;margin:60px 20px">Read the <a href="#">terms</a> and the <a href="#">privacy policy</a> before you send the form.</p>`,
  );
  assert.deepEqual(await findSmallTargets(page), []);
  await page.close();
});

test('a checkbox counts together with its label, and what cannot be tapped is left out', async () => {
  const page = await phone(
    `<div style="padding:30px"><label style="display:block;height:32px;line-height:32px"><input type="checkbox" style="width:13px;height:13px"> Remember me</label>
     <label style="display:block;height:32px;line-height:32px"><input type="checkbox" style="width:13px;height:13px"> Send me news</label></div>
     <div style="display:flex;gap:2px;padding:30px">
       ${icon('off', 'visibility:hidden')}${icon('dead" disabled x="')}
       <a href="#" style="position:absolute;width:1px;height:1px;overflow:hidden">Skip to content</a>
       <a id="wrap" href="#" style="display:block;width:60px;height:40px"><button style="width:10px;height:10px;padding:0;border:0"></button></a>
     </div>`,
  );
  assert.deepEqual(await findSmallTargets(page), []);
  await page.close();
});

test('two bare checkboxes side by side are too small', async () => {
  const page = await phone(
    `<div style="padding:40px"><input id="a" type="checkbox" style="width:13px;height:13px;margin:0 3px"><input id="b" type="checkbox" style="width:13px;height:13px;margin:0 3px"></div>`,
  );
  assert.deepEqual(
    (await findSmallTargets(page)).map((one) => `${one.element} ${one.width}x${one.height}`),
    ['input#a 13x13', 'input#b 13x13'],
  );
  await page.close();
});

test('small links packed into a menu are not taken for a sentence', async () => {
  const page = await phone(
    `<nav style="width:60px;font-size:12px;line-height:14px;margin:40px"><a id="one" href="#">Home</a> <a href="#">About</a> <a href="#">Blog</a> <a href="#">Contact</a></nav>`,
  );
  const found = await findSmallTargets(page);
  assert.equal(found.length, 4);
  assert.equal(found[0]!.height, 14);
  await page.close();
});

test('a page or a card that listens for clicks does not hide the small buttons inside it', async () => {
  const page = await phone(
    `<div onclick="void 0" style="padding:40px"><div style="display:flex;gap:4px">${icon('close')}${icon('share')}</div></div>`,
  );
  await page.evaluate(() => document.body.setAttribute('onclick', 'void 0'));
  assert.deepEqual(
    (await findSmallTargets(page)).map((one) => one.element),
    ['button#close', 'button#share'],
  );
  await page.close();
});
