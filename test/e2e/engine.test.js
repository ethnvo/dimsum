import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, rgb, luminance, state, getStorage, SURFACE, EDGE, INK } from './harness.js';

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

async function open(host, file, b = browser) {
  const page = await b.ctx.newPage();
  await page.goto(server.url(host, file));
  return page;
}
// A light page, converted: resolves once the body background has landed on the dark surface.
async function converted(host, file = 'light.html') {
  const page = await open(host, file);
  await untilStyle(page, 'body', 'background-color', SURFACE);
  return page;
}

test('a light page turns dark: white becomes the surface, black text becomes soft white', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'body', 'color'), INK);
  const html = luminance(await style(page, 'html', 'background-color'));
  assert.ok(html < 0.03 && html > luminance(SURFACE), `html background luminance ${html}`);
  await page.close();
});

test('a brand-colored button keeps its color and its white label', async () => {
  const page = await converted('basic');
  const [r, g, b] = rgb(await style(page, '.btn', 'background-color'));
  assert.ok(b > r + 60 && b > g + 30, `button is no longer blue: ${[r, g, b]}`);
  const lum = luminance(await style(page, '.btn', 'background-color'));
  assert.ok(lum > 0.06 && lum < 0.2, `button luminance ${lum}`);
  assert.equal(await style(page, '.btn', 'color'), 'rgb(255, 255, 255)');
  await page.close();
});

test('borders fold down to a visible edge and dark shadows are kept', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.card', 'border-top-color'), EDGE);
  assert.match(await style(page, '.card', 'box-shadow'), /^rgba\(0, 0, 0, 0\.2\)/);
  await page.close();
});

test('secondary text stays dimmer than primary text, links stay blue, both readable', async () => {
  const page = await converted('basic');
  const muted = luminance(await style(page, '.muted', 'color'));
  assert.ok(muted < luminance(INK) && muted > 0.25, `muted luminance ${muted}`);
  const link = await style(page, 'a', 'color');
  const [r, , b] = rgb(link);
  assert.ok(b > r + 40 && luminance(link) > 0.25, `link ${link}`);
  await page.close();
});

test('gradients are converted stop by stop', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.grad', 'background-image'), `linear-gradient(${SURFACE}, ${SURFACE})`);
  await page.close();
});

test('rules inside @media and @supports are converted', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.mq', 'background-color'), SURFACE);
  assert.equal(await style(page, '.deep', 'background-color'), SURFACE);
  await page.close();
});

test("the page's own cascade decides the winner: !important, nesting and layers behave as before", async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.imp.low', 'background-color'), SURFACE, '!important rule should still win');
  assert.equal(await style(page, '.nest .inner', 'background-color'), SURFACE, 'nested rule');
  assert.equal(await style(page, '.nest .inner', 'color'), INK, 'nested rule');
  assert.equal(await style(page, '.layered', 'background-color'), SURFACE, 'layered rule');
  assert.equal(await style(page, '.layered.loser', 'background-color'), 'rgb(30, 30, 30)', 'stronger rule in the same layer');
  assert.equal(await style(page, '.layered.unlayered-wins', 'background-color'), 'rgb(30, 30, 30)', 'unlayered rule must still beat the layer');
  await page.close();
});

test('state and pseudo-element rules are converted too', async () => {
  const page = await converted('basic');
  await page.hover('.hover');
  await untilStyle(page, '.hover', 'background-color', SURFACE);
  assert.equal(await style(page, '.before', 'color', '::before'), INK);
  assert.equal(await style(page, '.before', 'background-color', '::before'), SURFACE);
  await page.close();
});

test('colors inside running keyframe animations are converted', async () => {
  const page = await converted('basic');
  await untilStyle(page, '.anim', 'background-color', SURFACE);
  await page.close();
});

test('form controls and scrollbars are told the page is dark', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark');
  assert.equal(await style(page, '.scheme', 'color-scheme'), 'dark');
  await page.close();
});

test('printing keeps the original light colors', async () => {
  const page = await converted('basic');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(0, 0, 0)');
  await page.close();
});

test("the page's DOM is left exactly as the site wrote it", async () => {
  const page = await converted('basic');
  const reference = await open('basic', 'light.html', plain);
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), await reference.evaluate(() => document.documentElement.outerHTML));
  await page.close();
  await reference.close();
});

test('an already-dark page is left exactly as it is, light accents included', async () => {
  const page = await open('native', 'dark.html');
  await waitFor(async () => (await state(browser, 'native.localhost'))?.verdict === 'dark', { message: 'the page to be judged dark' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(13, 17, 23)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(230, 237, 243)');
  assert.equal(await style(page, '.cta', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, '.cta', 'color'), 'rgb(0, 0, 0)');
  assert.equal(await style(page, '.badge', 'background-color'), 'rgb(246, 248, 250)');
  assert.equal(await style(page, '.inline-light', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'html', 'color-scheme'), 'normal');
  const st = await state(browser, 'native.localhost');
  assert.equal(st.active, false);
  await page.close();
});

test('what it learned about a site is remembered for the next visit', async () => {
  const dark = await open('memo-dark', 'dark.html');
  const light = await open('memo-light', 'light.html');
  const port = new URL(server.origin('x')).port;
  await waitFor(async () => {
    const s = await getStorage(browser, [`v:memo-dark.localhost:${port}`, `v:memo-light.localhost:${port}`]);
    return s[`v:memo-dark.localhost:${port}`]?.v === 'dark' && s[`v:memo-light.localhost:${port}`]?.v === 'light';
  }, { timeout: 8000, message: 'both verdicts to be stored' });
  await dark.close();
  await light.close();
});
