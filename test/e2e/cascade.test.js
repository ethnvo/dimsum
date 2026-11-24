import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, colorOf, untilColor, rgb, SURFACE, INK } from './harness.js';

let server, browser, plain;
before(async () => {
  server = await serve();
  browser = await launch();
  plain = await launch({ extension: false });
});
after(async () => {
  await browser?.close();
  await plain?.close();
  await server?.close();
});

async function open(host = 'cascade', b = browser) {
  const page = await b.ctx.newPage();
  await page.goto(server.url(host, 'cascade.html'));
  if (b === browser) await untilColor(page, 'body', 'background-color', SURFACE);
  return page;
}
const CLEAR = 'rgba(0, 0, 0, 0)';

test('a later rule of equal weight still wins when its own value needed no conversion', async () => {
  const page = await open();
  assert.equal(await colorOf(page, '#ghost', 'background-color'), CLEAR, 'transparent must not be replaced by the earlier rule');
  assert.equal(await colorOf(page, '#ghost', 'border-top-color'), CLEAR);
  assert.equal(await colorOf(page, '#gold', 'color'), 'rgb(255, 215, 0)');
  assert.equal(await colorOf(page, '#navy', 'background-color'), 'rgb(10, 31, 68)');
  await page.close();
});

test('...and that includes images: a later photo is not replaced by an earlier converted gradient', async () => {
  const page = await open();
  const image = await style(page, '#photo', 'background-image');
  assert.ok(image.includes('photo-dark.png') && !image.includes('gradient'), image);
  await page.close();
});

test('a longhand after a var() shorthand keeps overriding it', async () => {
  const page = await open();
  assert.equal(await colorOf(page, '#sp', 'border-top-color'), CLEAR);
  const side = await colorOf(page, '#sp', 'border-right-color');
  assert.notEqual(side, 'rgb(221, 221, 221)', 'the var() part is still converted');
  await page.close();
});

test('a rule in an anonymous layer does not start beating named layers', async () => {
  const page = await open();
  assert.equal(await colorOf(page, '#x', 'background-color'), 'rgb(122, 0, 0)');
  await page.close();
});

test('layered @imports of a stylesheet from another origin keep their layer', async () => {
  const page = await open();
  const [r, g, b] = rgb(await untilColor(page, '#btn', 'background-color', (c) => c && c !== SURFACE && c !== 'rgb(255, 255, 255)'));
  assert.ok(r > 110 && g < 70 && b < 90, `button should still be red: ${[r, g, b]}`);
  await page.close();
});

test('relative urls inside copied keyframes still resolve against their stylesheet', async () => {
  const page = await open('kf');
  await untilColor(page, '#kf', 'background-color', SURFACE);
  await page.waitForTimeout(400);
  const hits = server.hits.filter((h) => h.startsWith('kf.localhost') && /\/[ab]\.png$/.test(h));
  assert.ok(hits.length > 0 && hits.every((h) => h.includes('/sub/')), `image requests: ${hits}`);
  await page.close();
});

test('a stylesheet @imported by a <style> that arrives late is converted when it arrives', async () => {
  const page = await open('lateimport');
  await untilColor(page, '#late', 'background-color', SURFACE, { timeout: 6000 });
  assert.equal(await colorOf(page, '#late', 'color'), INK);
  await page.close();
});

test('apart from colors, the converted page computes exactly like the original', async () => {
  // every property that is not a color must come out identical with and without the extension
  const page = await open();
  const reference = await open('cascade', plain);
  await untilColor(page, '#late', 'background-color', SURFACE, { timeout: 6000 });
  await waitFor(async () => (await colorOf(reference, '#late', 'background-color')) === 'rgb(255, 255, 255)', { timeout: 6000, message: 'reference to finish loading' });
  const snapshot = (p) => p.evaluate(() => [...document.querySelectorAll('body, body *')].map((el) => {
    const cs = getComputedStyle(el);
    const out = {};
    for (const name of ['display', 'border-top-width', 'border-top-style', 'background-size', 'background-repeat', 'background-position', 'animation-name', 'width', 'height', 'font-size', 'margin-top', 'padding-top']) out[name] = cs.getPropertyValue(name);
    return [el.id || el.localName, out];
  }));
  assert.deepEqual(await snapshot(page), await snapshot(reference));
  await page.close();
  await reference.close();
});

// ---- converted copies of variables must never outlive the value they were made from ----------

async function openCopies() {
  const page = await browser.ctx.newPage();
  await page.goto(server.url('copies', 'copies.html'));
  await untilColor(page, 'body', 'background-color', SURFACE);
  return page;
}
const isBlue = (c) => { const [r, g, b] = rgb(c); return b > r + 60 && b > g + 20; };

test('a variable redefined through another variable is followed', async () => {
  const page = await openCopies();
  assert.equal(await colorOf(page, '#box-plain', 'background-color'), SURFACE);
  assert.ok(isBlue(await colorOf(page, '#box-brand', 'background-color')), await colorOf(page, '#box-brand', 'background-color'));
  await page.close();
});

test('a variable redefined in a stylesheet that cannot be read still shows its real value', async () => {
  const page = await openCopies();
  await untilColor(page, '#btn', 'background-color', (c) => c && isBlue(c));
  await page.close();
});

test('a variable redefined to something that is not a literal color (a system color) is not shown stale', async () => {
  const page = await openCopies();
  await untilColor(page, '#sys', 'background-color', 'rgb(18, 18, 18)');
  await untilColor(page, '#inline-tok', 'background-color', 'rgb(18, 18, 18)');
  await page.close();
});

test('a variable first given a value by script, after the page was converted, is picked up', async () => {
  const page = await openCopies();
  await page.waitForTimeout(600);
  await page.evaluate(() => window.setLate());
  await untilColor(page, '#late-root', 'background-color', SURFACE);
  await page.close();
});
