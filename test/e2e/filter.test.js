import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, pixel, pixelOf, state, setStorage } from './harness.js';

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
const paperOf = async (page) => { const b = await page.locator('#doc').boundingBox(); return pixel(page, b.x + 10, b.y + 10); };
const inkOf = async (page) => { const b = await page.locator('#doc').boundingBox(); return pixel(page, b.x + 150, b.y + 60); };
const isDark = ([r, g, b]) => r < 60 && g < 60 && b < 60;
const isLight = ([r, g, b]) => r > 200 && g > 200 && b > 200;

test('the normal conversion cannot reach pixels drawn on a canvas (why simple invert exists)', async () => {
  const page = await open('canvas-plain', 'canvas.html');
  await waitFor(async () => (await state(browser, 'canvas-plain.localhost'))?.active === true, { message: 'conversion' });
  assert.ok(isLight(await paperOf(page)), 'canvas paper is still white');
  await page.close();
});

test('simple invert darkens canvas-drawn pages, and photos come out looking normal', async () => {
  await setStorage(browser, { [`s:${server.host('canvas')}`]: { filter: true } });
  const page = await open('canvas', 'canvas.html');
  await waitFor(async () => isDark(await paperOf(page)), { message: 'canvas paper to turn dark' });
  assert.ok(isLight(await inkOf(page)), 'canvas ink is now light');
  const [r, g, b] = await pixelOf(page, '#photo');
  assert.ok(g > r && g > b && g > 50 && g < 140, `photo should still be its dark green, got ${[r, g, b]}`);
  const body = await pixel(page, 700, 400);
  assert.ok(isDark(body), `page background ${body}`);
  assert.equal((await state(browser, 'canvas.localhost')).engine, 'filter');
  await page.close();
});

test('simple invert is switched on and off live', async () => {
  const page = await open('canvas-live', 'canvas.html');
  await waitFor(async () => (await state(browser, 'canvas-live.localhost'))?.active === true, { message: 'conversion' });
  await setStorage(browser, { [`s:${server.host('canvas-live')}`]: { filter: true } });
  await waitFor(async () => isDark(await paperOf(page)), { message: 'canvas paper to turn dark' });
  await setStorage(browser, { [`s:${server.host('canvas-live')}`]: { filter: false } });
  await waitFor(async () => isLight(await paperOf(page)), { message: 'canvas paper to turn back' });
  assert.equal((await state(browser, 'canvas-live.localhost')).engine, 'dynamic');
  await page.close();
});

test('simple invert never flips a page that is already dark', async () => {
  await setStorage(browser, { [`s:${server.host('filter-dark')}`]: { filter: true } });
  const page = await open('filter-dark', 'dark.html');
  await waitFor(async () => (await state(browser, 'filter-dark.localhost'))?.verdict === 'dark', { message: 'verdict' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, 'html', 'filter'), 'none');
  assert.ok(isDark(await pixel(page, 700, 500)));
  await page.close();
});

test('with simple invert the page still tells form controls it is light, so they flip with everything else', async () => {
  await setStorage(browser, { [`s:${server.host('filter-scheme')}`]: { filter: true } });
  const page = await open('filter-scheme', 'canvas.html');
  await waitFor(async () => isDark(await paperOf(page)), { message: 'canvas paper to turn dark' });
  assert.equal(await style(page, 'html', 'color-scheme'), 'normal');
  await page.close();
});

// ---- PDFs: Chrome's viewer is a plugin we cannot style inside, so the whole view is inverted ----

const pdfPage = (page) => pixel(page, 650, 250); // inside the sheet of paper

test('a PDF is darkened: white paper turns dark', async () => {
  const page = await open('pdf', 'doc.pdf');
  await waitFor(async () => (await state(browser, 'pdf.localhost'))?.engine === 'pdf', { message: 'pdf mode' });
  await waitFor(async () => isDark(await pdfPage(page)), { message: 'pdf paper to turn dark' });
  await page.close();
});

test('PDF darkening has its own switch, and "never on this site" covers PDFs too', async () => {
  const page = await open('pdf-off', 'doc.pdf');
  await waitFor(async () => (await state(browser, 'pdf-off.localhost'))?.engine === 'pdf', { message: 'pdf mode' });
  await waitFor(async () => isDark(await pdfPage(page)), { message: 'pdf paper to turn dark' });
  try {
    await setStorage(browser, { settings: { pdf: false } });
    await waitFor(async () => isLight(await pdfPage(page)), { message: 'pdf paper to turn back' });
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await waitFor(async () => isDark(await pdfPage(page)), { message: 'pdf paper to turn dark again' });
  await setStorage(browser, { [`s:${server.host('pdf-off')}`]: { mode: 'off' } });
  await waitFor(async () => isLight(await pdfPage(page)), { message: 'pdf paper to turn back for the site' });
  await page.close();
});
