// Pages that try to overwhelm it. Own browser: a renderer that hangs must not take other tests with it.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, colorOf, untilColor, untilStyle, style, SURFACE } from './harness.js';

let server, browser;
before(async () => {
  server = await serve();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const within = (ms, promise, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(`${what} did not finish within ${ms}ms`)), ms))]);

test('a page with far more distinct inline colors than it will track stays responsive', { timeout: 60000 }, async () => {
  const page = await browser.ctx.newPage();
  await within(20000, page.goto(server.url('many', 'many.html?n=13000')), 'loading the page');
  await within(10000, untilColor(page, 'body', 'background-color', SURFACE), 'converting the page');
  // still answering after everything settled
  await page.waitForTimeout(1500);
  assert.equal(await within(5000, page.evaluate(() => document.querySelectorAll('i').length), 'asking the page a question'), 13000);
  // the cells it did get to are converted (light cell colors fold down to dark ones)
  const first = await colorOf(page, 'i', 'background-color');
  assert.notEqual(first, 'rgb(200, 0, 0)');
  await page.close();
});

test('an image whose address contains control characters does not break the rules of other images', async () => {
  const page = await browser.ctx.newPage();
  await page.goto(server.url('oddsrc', 'images.html'));
  const dimmed = (f) => /^brightness\(0?\.\d+\)$|^url\("data:image\/svg\+xml/.test(f || '');
  await untilStyle(page, '#product', 'filter', dimmed);
  await page.evaluate(() => {
    for (const odd of ['\r', '\f']) {
      const img = new Image(60, 60);
      img.className = 'odd';
      img.setAttribute('src', `/gen/product-white.png?odd=${odd}1`);
      document.body.append(img);
    }
  });
  await waitFor(() => page.evaluate(() => [...document.querySelectorAll('img.odd')].every((i) => i.complete && i.naturalWidth > 0)), { message: 'odd images to load' });
  await page.waitForTimeout(600);
  // an ordinary image that shows up afterwards must still get its rule, and keep the old ones
  await page.evaluate(() => {
    const img = new Image(60, 60);
    img.id = 'after';
    img.src = '/gen/product-white.png?after';
    document.body.append(img);
  });
  await untilStyle(page, '#after', 'filter', dimmed);
  assert.ok(dimmed(await style(page, '#product', 'filter')), `#product lost its rule: ${await style(page, '#product', 'filter')}`);
  for (const f of await page.evaluate(() => [...document.querySelectorAll('img.odd')].map((i) => getComputedStyle(i).filter))) assert.ok(dimmed(f), `odd image: ${f}`);
  await page.close();
});
