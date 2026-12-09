import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, untilColor, pixel, state, setStorage, SURFACE } from './harness.js';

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
// How far an image's whites are taken down (1 = not at all), read from either form of the
// filter: plain brightness(), or the svg filter that dims grays and keeps colors.
const viaSvg = (f) => /^url\("data:image\/svg\+xml/.test(f || '');
const dimmed = (f) => {
  const m = /^brightness\((0?\.\d+)\)$/.exec(f || '');
  if (m) return Number(m[1]);
  const k = viaSvg(f) && /k2="([\d.]+)"/.exec(decodeURIComponent(f));
  return k ? Number(k[1]) : null;
};
const untilDimmed = (page, sel) => untilStyle(page, sel, 'filter', (f) => dimmed(f) !== null && dimmed(f) < 1);
const untilFlipped = (page, sel) => untilStyle(page, sel, 'filter', (f) => /invert/.test(f || ''));
async function cornerOf(page, sel) {
  const box = await page.locator(sel).boundingBox();
  return pixel(page, box.x + 3, box.y + 3);
}
async function centerOf(page, sel) {
  const box = await page.locator(sel).boundingBox();
  return pixel(page, box.x + box.width / 2, box.y + box.height / 2);
}

test('an image on a white background is dimmed, and the whiter it is the more', async () => {
  const page = await open('img', 'images.html');
  const product = dimmed(await untilDimmed(page, '#product'));
  const whiteOnWhite = dimmed(await untilDimmed(page, '#wow'));
  assert.ok(product >= 0.55 && product <= 0.8, `product whites at ${product}`);
  assert.ok(whiteOnWhite < product, `white-on-white ${whiteOnWhite} should be dimmer than ${product}`);
  const [r, g, b] = await cornerOf(page, '#product');
  assert.ok(r < 205 && r > 135 && r === g && g === b, `white corner now ${[r, g, b]}`);
  await page.close();
});

test('the white of a product picture is dimmed, the colors of the product are not', async () => {
  const page = await open('imgcolor', 'images.html');
  const whites = dimmed(await untilDimmed(page, '#product'));
  const corner = await cornerOf(page, '#product');
  assert.ok(Math.abs(corner[0] - 255 * whites) <= 3, `white ${corner} should be about ${Math.round(255 * whites)}`);
  const shirt = await centerOf(page, '#product'); // navy: rgb(28, 52, 140)
  for (const [i, want] of [28, 52, 140].entries()) assert.ok(Math.abs(shirt[i] - want) <= 3, `the navy block came out ${shirt}`);
  await page.close();
});

test('a white product on a white background keeps its shading', async () => {
  const page = await open('imgwow', 'images.html');
  await untilDimmed(page, '#wow');
  const bg = (await cornerOf(page, '#wow'))[0]; // was 255
  const product = (await centerOf(page, '#wow'))[0]; // was 236
  assert.ok(bg < 200, `background ${bg}`);
  assert.ok(Math.abs(bg / product - 255 / 236) < 0.02, `background ${bg} and product ${product} should keep their ratio`);
  await page.close();
});

test('where the page forbids data: images, plain dimming is used and the page hears of no violation', async () => {
  for (const [how, file] of [['strict header', 'images-csp.html?csp'], ['report-only header', 'images-csp.html?csp=report'], ['meta tag', 'images-meta.html']]) {
    const page = await open(`imgcsp-${how.split(' ')[0]}`, file);
    const f = await untilDimmed(page, '#product');
    assert.match(f, /^brightness\(/, `${how}: ${f.slice(0, 40)}`);
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => window.violations), [], how);
    await page.close();
  }
});

test('a policy in a <meta> tag is honored even when the page is one we already know and start on at once', async () => {
  for (const visit of ['first', 'second']) {
    const page = await open('imgmeta-late', 'images-meta-late.html');
    const f = await untilDimmed(page, '#product');
    assert.match(f, /^brightness\(/, `${visit} visit: ${f.slice(0, 40)}`);
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => window.violations), [], `${visit} visit`);
    await waitFor(() => page.evaluate(() => localStorage.getItem('dimsum') === 'l'), { message: 'the site to be remembered as light' });
    await page.close();
  }
});

test('where the page allows data: images, the color-keeping filter is used, again without a violation', async () => {
  const page = await open('imgcsp-data', 'images-csp.html?csp=data');
  const f = await untilDimmed(page, '#product');
  assert.ok(viaSvg(f), f.slice(0, 40));
  const shirt = await centerOf(page, '#product');
  for (const [i, want] of [28, 52, 140].entries()) assert.ok(Math.abs(shirt[i] - want) <= 3, `the navy block came out ${shirt}`);
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  await page.close();
});

test('a diagram drawn on transparency gets its paper back, so its black lettering can be read', async () => {
  const page = await open('imgpaper', 'images.html');
  const bg = await untilColor(page, '#diagram', 'background-color', (c) => c && c !== 'rgba(0, 0, 0, 0)', { message: 'the diagram to get a backing' });
  const [r, g, b] = bg.match(/\d+/g).map(Number);
  assert.ok(r > 170 && r < 225 && r === g && g === b, `a light gray, not ${bg}`);
  assert.equal(await style(page, '#diagram', 'filter'), 'none', 'its colors are left as they are');
  // the outline of the panel (black) is now on that paper
  const box = await page.locator('#diagram').boundingBox();
  const outline = await pixel(page, box.x + 34, box.y + 100);
  const paper = await pixel(page, box.x + 300, box.y + 10);
  assert.ok(outline[0] < 60 && paper[0] > 170, `outline ${outline} on paper ${paper}`);
  // a small one (an icon, a logo) is not turned into a gray tile
  await page.waitForTimeout(300);
  assert.equal(await style(page, '#diagram-small', 'background-color'), 'rgba(0, 0, 0, 0)');
  await page.close();
});

test('a black-and-white drawing on transparency is flipped instead: light lines on the dark page', async () => {
  const page = await open('imgline', 'images.html');
  await untilFlipped(page, '#diagram-gray');
  assert.equal(await style(page, '#diagram-gray', 'background-color'), 'rgba(0, 0, 0, 0)');
  await page.close();
});

test('a black product cut out of its photo gets paper as well - it is not flipped into a white one', async () => {
  const page = await open('imgcutout', 'images.html');
  await untilColor(page, '#cutout', 'background-color', (c) => c && c !== 'rgba(0, 0, 0, 0)', { message: 'the cut-out to get a backing' });
  assert.equal(await style(page, '#cutout', 'filter'), 'none');
  await page.close();
});

test('so does one in flat black (a black t-shirt): the grain of a photo tells it from a logo', async () => {
  const page = await open('imgcutoutflat', 'images.html');
  for (const sel of ['#cutout-flat', '#cutout-flat-xo']) {
    await untilColor(page, sel, 'background-color', (c) => c && c !== 'rgba(0, 0, 0, 0)', { message: `${sel} to get a backing` });
    assert.equal(await style(page, sel, 'filter'), 'none');
  }
  await page.close();
});

test('on a site that is already dark, a diagram gets paper where it sits on the dark page, not where the site gave it a white card', async () => {
  const page = await open('imgpaper-dark', 'dark-images.html');
  await untilColor(page, '#diagram-dark', 'background-color', (c) => c && c !== 'rgba(0, 0, 0, 0)', { message: 'the diagram on the dark page to get a backing' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, '#diagram-on-card', 'background-color'), 'rgba(0, 0, 0, 0)');
  // a dark product the site itself shows on its dark page is the site's business
  assert.equal(await style(page, '#cutout-dark', 'background-color'), 'rgba(0, 0, 0, 0)');
  assert.equal(await style(page, '#cutout-dark', 'filter'), 'none');
  await page.close();
});

test('photos are not touched, dark or bright', async () => {
  const page = await open('img', 'images.html');
  await untilDimmed(page, '#product'); // the page has been processed
  await untilDimmed(page, '#product-xo');
  assert.equal(await style(page, '#photo', 'filter'), 'none');
  assert.equal(await style(page, '#sky', 'filter'), 'none');
  await page.close();
});

test('a dark logo on transparency is flipped to light; light and colorful ones are left alone', async () => {
  const page = await open('img', 'images.html');
  await untilFlipped(page, '#logo-dark');
  const [r, g, b] = await centerOf(page, '#logo-dark');
  assert.ok(r > 190 && g > 190 && b > 190, `logo is now ${[r, g, b]}`);
  assert.equal(await style(page, '#logo-light', 'filter'), 'none');
  assert.equal(await style(page, '#logo-color', 'filter'), 'none');
  await page.close();
});

test('a logo with a mark in color and lettering in black keeps its colors and gets its lettering lifted to light', async () => {
  const page = await open('img', 'images.html');
  const f = await untilStyle(page, '#wordmark', 'filter', (v) => /data:image\/svg/.test(v || ''), { message: 'the logo to get its filter' });
  assert.match(decodeURIComponent(f), /feMerge/, 'the one that lifts dark ink, not a flip and not a dimmer');
  const box = await page.locator('#wordmark').boundingBox();
  const mark = await pixel(page, box.x + 28, box.y + 36); // inside the teal mark
  const letter = await pixel(page, box.x + 66, box.y + 36); // inside a stroke of the lettering
  const between = await pixel(page, box.x + 72, box.y + 36); // the gap between two strokes: the page shows through
  assert.ok(Math.abs(mark[0] - 22) <= 4 && Math.abs(mark[1] - 163) <= 4 && Math.abs(mark[2] - 148) <= 4, `the mark is still teal: ${mark}`);
  assert.ok(letter.every((v) => v > 190), `the lettering is light now: ${letter}`);
  assert.ok(between.every((v) => v < 60), `and nothing was painted where the picture is empty: ${between}`);
  await page.close();
});

test('images served from other origins get the same treatment', async () => {
  const page = await open('img', 'images.html');
  await untilDimmed(page, '#product-xo');
  await untilFlipped(page, '#logo-dark-xo');
  await page.close();
});

test('svg images are judged too, same-origin and not', async () => {
  const page = await open('img', 'images.html');
  await untilFlipped(page, '#svg');
  await untilFlipped(page, '#svg-xo');
  await page.close();
});

test('srcset-only images, images in shadow roots, late and swapped images are all handled', async () => {
  const page = await open('img', 'images.html');
  await untilDimmed(page, '#srcset');
  await untilDimmed(page, 'x-pic >>> #in-shadow');
  await page.evaluate(() => window.later());
  await untilDimmed(page, '#added');
  assert.equal(await style(page, '#photo', 'filter'), 'none');
  await page.evaluate(() => window.swap());
  await untilDimmed(page, '#photo');
  await page.close();
});

test('nothing is written to the image elements or the page', async () => {
  const page = await open('img', 'images.html');
  const reference = await open('img', 'images.html', plain);
  await untilDimmed(page, '#product');
  await untilFlipped(page, '#logo-dark');
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), await reference.evaluate(() => document.documentElement.outerHTML));
  await page.close();
  await reference.close();
});

test('on a site that is already dark: glare is dimmed, a dark logo flips only where its backdrop is dark', async () => {
  const page = await open('imgdark', 'dark-images.html');
  await untilDimmed(page, '#product');
  await untilFlipped(page, '#logo-dark');
  assert.equal(await style(page, '#photo', 'filter'), 'none');
  assert.equal(await style(page, '#logo-on-card', 'filter'), 'none', 'a dark logo on a white card must stay dark');
  assert.equal((await state(browser, 'imgdark.localhost')).active, false, 'the color engine stays off on a dark site');
  await page.close();
});

test('the image setting switches it off live, and the strength setting changes how much', async () => {
  const page = await open('imgset', 'images.html');
  const normal = dimmed(await untilDimmed(page, '#product'));
  try {
    await setStorage(browser, { settings: { imageStrength: 0.5 } });
    await untilStyle(page, '#product', 'filter', (f) => dimmed(f) !== null && dimmed(f) < normal - 0.1);
    await setStorage(browser, { settings: { images: false } });
    await untilStyle(page, '#product', 'filter', 'none');
    await untilStyle(page, '#logo-dark', 'filter', 'none');
    await untilColor(page, 'body', 'background-color', SURFACE); // the rest of dark mode is unaffected
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await untilDimmed(page, '#product');
  await page.close();
});

test('with dark mode off for a site, its images are left alone too', async () => {
  await setStorage(browser, { [`s:${server.host('imgoff')}`]: { mode: 'off' } });
  const page = await open('imgoff', 'images.html');
  await page.waitForTimeout(900);
  assert.equal(await style(page, '#product', 'filter'), 'none');
  assert.equal(await style(page, '#logo-dark', 'filter'), 'none');
  await page.close();
});

test('a product picture "multiplied" into its light tile does not turn black when the tile goes dark', async () => {
  const page = await open('blend', 'blend.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const id of ['#blended', '#blended-inline']) {
    await untilStyle(page, id, 'mix-blend-mode', 'normal', { message: `${id}: the blending to be taken off` });
    await untilDimmed(page, id);
    const shirt = await centerOf(page, id); // navy: rgb(28, 52, 140)
    assert.ok(shirt[2] > 100, `${id}: the navy shirt is still navy, not ${shirt}`);
  }
  assert.equal(await style(page, '#meta', 'mix-blend-mode'), 'normal');
  assert.equal(await style(page, '#tex', 'background-blend-mode'), 'normal');
  assert.equal(await style(page, '#glow', 'mix-blend-mode'), 'screen', 'blend modes that do not darken are not ours to touch');
  await page.close();
});

// ---- screenshots -----------------------------------------------------------------------------------

const turned = (f) => viaSvg(f) && /feMorphology/.test(decodeURIComponent(f));
const untilTurned = (page, sel) => untilStyle(page, sel, 'filter', turned);
async function at(page, sel, x, y) {
  const box = await page.locator(sel).boundingBox();
  return pixel(page, box.x + x, box.y + y);
}
const near = (got, want, slack = 6) => got.every((v, i) => Math.abs(v - want[i]) <= slack);

test('a screenshot of a light app is turned dark: paper dark, lettering light, its colors kept', async () => {
  const page = await open('shots', 'screens.html');
  await untilTurned(page, '#shot');
  assert.ok(near(await at(page, '#shot', 5, 5), [23, 23, 23]), `white paper came out ${await at(page, '#shot', 5, 5)}`);
  assert.ok(near(await at(page, '#shot', 70, 450), [216, 216, 216], 12), `black lettering came out ${await at(page, '#shot', 70, 450)}`);
  const bubble = await at(page, '#shot', 100, 264);
  assert.ok(bubble[0] > 30 && bubble[0] < 60, `the gray bubble came out ${bubble}`);
  assert.ok(near(await at(page, '#shot', 270, 44), [11, 132, 254]), `the blue bubble came out ${await at(page, '#shot', 270, 44)}`);
  const letter = await at(page, '#shot', 210, 54);
  assert.ok(letter.every((v) => v > 225), `white lettering in the blue bubble came out ${letter}`);
  await page.close();
});

test('a product on white next to it is still only dimmed', async () => {
  const page = await open('shots2', 'screens.html');
  await untilTurned(page, '#shot');
  const f = await untilDimmed(page, '#product');
  assert.equal(turned(f), false);
  await page.close();
});

test('a screenshot served from another origin is turned dark too', async () => {
  const page = await open('shots3', 'screens.html');
  await untilTurned(page, '#shot-xo');
  assert.ok(near(await at(page, '#shot-xo', 5, 5), [23, 23, 23]));
  await page.close();
});

test('where the page forbids data: images, a screenshot is dimmed the plain way', async () => {
  const page = await open('shots4', 'screens.html?csp');
  assert.match(await untilDimmed(page, '#shot'), /^brightness\(/);
  await page.close();
});

test('the surface and text settings decide what a screenshot is turned into', async () => {
  const page = await open('shots5', 'screens.html');
  await untilTurned(page, '#shot');
  const before = await at(page, '#shot', 5, 5);
  try {
    await setStorage(browser, { settings: { surface: 0.3 } });
    await waitFor(async () => (await at(page, '#shot', 5, 5))[0] > before[0] + 15, { message: 'the paper of the screenshot to follow the surface setting' });
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
});
