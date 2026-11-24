import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, colorOf, untilColor, decodePng, setStorage, SURFACE, INK } from './harness.js';

let server, browser;
before(async () => {
  server = await serve();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(host, file) {
  const page = await browser.ctx.newPage();
  await page.goto(server.url(host, file));
  return page;
}
const WHITE = 'rgb(255, 255, 255)';

test('an inline svg icon that relies on the default black fill becomes light', async () => {
  const page = await open('svg', 'svg.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#plain-shape', 'fill', INK);
  await page.close();
});

test('an inline svg with its own light parts keeps its black marks (a QR code must not go white-on-white)', async () => {
  const page = await open('svg', 'svg.html');
  await untilColor(page, '#plain-shape', 'fill', INK);
  assert.equal(await colorOf(page, '#qr-mark', 'fill'), 'rgb(0, 0, 0)');
  assert.equal(await colorOf(page, '#cur-shape', 'fill'), INK, 'currentColor follows the converted text color');
  await page.close();
});

test('frames inside a page are converted too, same site or not', async () => {
  const page = await open('frames', 'svg.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const name of ['child', 'other']) {
    const frame = await waitFor(async () => (await page.$(`#${name}`)).contentFrame(), { message: `${name} frame` });
    await waitFor(async () => (await frame.evaluate(() => getComputedStyle(document.body).backgroundColor)) === SURFACE, { message: `${name} frame to be converted` });
  }
  await page.close();
});

test('"never on this site" also covers the frames that site embeds', async () => {
  await setStorage(browser, { [`s:${server.host('frames-off')}`]: { mode: 'off' } });
  const page = await open('frames-off', 'svg.html');
  await page.waitForTimeout(900);
  assert.equal(await colorOf(page, 'body', 'background-color'), WHITE);
  for (const name of ['child', 'other']) {
    const frame = await (await page.$(`#${name}`)).contentFrame();
    assert.equal(await frame.evaluate(() => getComputedStyle(document.body).backgroundColor), WHITE, `${name} frame`);
  }
  await page.close();
});

test('once a site is known to be light, a later visit never paints white - even before its stylesheet can be converted', async () => {
  // The stylesheet lives on another origin and is slow: the page can paint with it ~400ms
  // before our own copy of it arrives. That gap is what the early dark backdrop is for.
  const page = await open('flash', 'slow.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === 'l'), { message: 'the site to be remembered as light' });

  // go to the page again in the same tab, like following a link within the site
  const shots = [];
  const started = Date.now();
  const nav = page.goto(server.url('flash', 'slow.html?again'), { waitUntil: 'load' });
  while (Date.now() - started < 2200) {
    try {
      shots.push([Date.now() - started, decodePng(await page.screenshot()).at(500, 350)]);
    } catch {
      /* navigation in flight */
    }
  }
  await nav;
  const bright = shots.filter(([, [r, g, b]]) => r > 120 && g > 120 && b > 120).map(([t]) => `${t}ms`);
  assert.deepEqual(bright, [], 'white frames seen');
  assert.ok(shots.filter(([t]) => t > 350 && t < 1000).length >= 2, `too few frames in the window that matters: ${shots.map(([t]) => t)}`);
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});
