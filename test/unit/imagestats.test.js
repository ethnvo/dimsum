import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/color.js';
import '../../src/shared/imagestats.js';

const { imagestats } = globalThis.Dimsum;

// Paint a w*h RGBA bitmap from a per-pixel function, like a tiny canvas.
function bitmap(w, h, at) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a = 255] = at(x, y);
    data.set([r, g, b, a], (y * w + x) * 4);
  }
  return [data, w, h];
}
const box = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
const noise = (x, y) => ((x * 73856093) ^ (y * 19349663)) & 31;
const judge = (w, h, at) => imagestats.classify(imagestats.measure(...bitmap(w, h, at)));

test('a product photo on a white studio background is glare', () => {
  // navy garment covering the middle ~35% of the frame, pure white around it
  const r = judge(48, 48, (x, y) => (box(x, y, 12, 8, 36, 42) ? [28, 52, 140] : [255, 255, 255]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount > 0.55 && r.amount < 0.75, `amount ${r.amount}`);
});

test('a white object on a white background is glare, at full strength', () => {
  const r = judge(48, 48, (x, y) => (box(x, y, 12, 8, 36, 42) ? [236, 236, 238] : [255, 255, 255]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount > 0.95, `amount ${r.amount}`);
});

test('a scanned page - black text on white, no margin of pure white needed - is glare', () => {
  const r = judge(48, 48, (x, y) => (y % 6 === 2 && x > 4 && x < 44 ? [20, 20, 20] : [250, 250, 248]));
  assert.equal(r.kind, 'glare');
});

test('an ordinary photo is left alone', () => {
  assert.equal(judge(48, 36, (x, y) => [40 + noise(x, y), 70 + noise(y, x), 35 + (noise(x + 7, y) >> 1)]).kind, 'none');
});

test('a bright but colorful photo (sky, sand, snow at sunset) is left alone', () => {
  assert.equal(judge(48, 36, (x, y) => [120 + y + (noise(x, y) >> 2), 170 + (y >> 1), 235]).kind, 'none');
  assert.equal(judge(48, 36, (x, y) => [250, 225 - (y >> 1), 170 + (noise(x, y) >> 2)]).kind, 'none');
});

test('a subject that fills the frame, with only a sliver of white, is left alone', () => {
  assert.equal(judge(48, 48, (x, y) => (box(x, y, 2, 2, 46, 46) ? [150 + noise(x, y), 60, 40] : [255, 255, 255])).kind, 'none');
});

test('a dark glyph on a transparent background needs lightening', () => {
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [12, 12, 12, 255] : [0, 0, 0, 0])).kind, 'glyph');
});

test('thin dark line art on transparency (a formula, a signature) needs lightening', () => {
  assert.equal(judge(48, 24, (x, y) => (y === 12 || x === 24 ? [0, 0, 0, 255] : [0, 0, 0, 0])).kind, 'glyph');
});

test('thin strokes that survive the thumbnail only as soft, half-transparent pixels are still a glyph', () => {
  // what a wordmark looks like once squeezed to 48x8: no fully opaque pixel left
  const r = judge(48, 8, (x, y) => ((x + y) % 3 === 0 ? [0, 0, 0, 95] : [0, 0, 0, 0]));
  assert.equal(r.kind, 'glyph');
});

test('light or colorful glyphs on transparency are already fine on a dark page', () => {
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [250, 250, 250, 255] : [0, 0, 0, 0])).kind, 'none');
  assert.equal(judge(48, 24, (x, y) => (box(x, y, 5, 7, 43, 17) ? [230, 60, 40, 255] : [0, 0, 0, 0])).kind, 'none');
});

test('a multi-color logo with some dark parts is not inverted', () => {
  // dark wordmark next to a saturated mark: inverting would wreck the mark's color
  const r = judge(48, 24, (x, y) => (box(x, y, 4, 6, 20, 18) ? [230, 60, 40, 255] : box(x, y, 24, 6, 44, 18) ? [15, 15, 15, 255] : [0, 0, 0, 0]));
  assert.notEqual(r.kind, 'glyph');
});

test('a dark photo with transparent rounded corners is not mistaken for a glyph', () => {
  const r = judge(48, 48, (x, y) => ((x < 3 || x > 44) && (y < 3 || y > 44) ? [0, 0, 0, 0] : [30 + noise(x, y), 35 + noise(y, x), 40]));
  assert.equal(r.kind, 'none');
});

test('an empty or fully transparent image is left alone', () => {
  assert.equal(judge(8, 8, () => [0, 0, 0, 0]).kind, 'none');
});

// ---- turning dark glyph images light (CSS background icons) ------------------------------------

const { color } = globalThis.Dimsum;
const theme = color.makeTheme();
const INK = 'rgb(232, 232, 232)'; // black as text, see color.test.js

test('lighten: dark pixels become light, light ones and alpha are left alone', () => {
  const data = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 128, 250, 250, 250, 255, 9, 9, 9, 0]);
  imagestats.lighten(data, theme);
  assert.deepEqual([...data], [232, 232, 232, 255, 232, 232, 232, 128, 250, 250, 250, 255, 9, 9, 9, 0]);
});

test('recolorSvg: dark paint attributes become light', () => {
  const out = imagestats.recolorSvg(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='#000'><path stroke="black" d='M0 0h16v16H0z'/></svg>`, theme);
  assert.ok(out.includes(`fill='${INK}'`), out);
  assert.ok(out.includes(`stroke="${INK}"`), out);
});

test('recolorSvg: an svg that relies on the default black fill gets a light default', () => {
  const out = imagestats.recolorSvg(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M0 0h16v16H0z'/></svg>`, theme);
  assert.match(out, new RegExp(`^<svg fill="${INK.replace(/[()]/g, '\\$&')}" `));
});

test('recolorSvg: paint set through style attributes and <style> blocks is converted too', () => {
  const out = imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg" fill="none"><style>.a{fill:#111;stroke:rgb(0, 0, 0)}</style><path class="a" style="fill: black" d="M0 0"/></svg>`, theme);
  assert.ok(!/#111|black|rgb\(0, 0, 0\)/.test(out), out);
  assert.ok(out.includes('fill="none"'), 'none stays none');
});

test('recolorSvg: leaves none, currentColor, gradients and already-light paint alone', () => {
  const src = `<svg xmlns="http://www.w3.org/2000/svg" fill="none"><path fill="currentColor" stroke="url(#g)" d="M0 0"/><path fill="#fff" d="M1 1"/></svg>`;
  assert.equal(imagestats.recolorSvg(src, theme), null, 'nothing to change is reported as null');
});

test('recolorSvg: does not mistake other attributes for paint', () => {
  const out = imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg" fill="#000" data-fill="#000" viewBox="0 0 1 1"><path fill-rule="evenodd" d="M0 0"/></svg>`, theme);
  assert.ok(out.includes('data-fill="#000"') && out.includes('fill-rule="evenodd"'), out);
});

test('recolorSvg: an svg that uses a mask or clip path is not rewritten (their black and white are not paint)', () => {
  assert.equal(imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg"><mask id="m"><rect fill="#fff"/><circle fill="#000"/></mask><rect fill="#000" mask="url(#m)"/></svg>`, theme), null);
  assert.equal(imagestats.recolorSvg(`<svg xmlns="http://www.w3.org/2000/svg"><clipPath id="c"><rect fill="#000"/></clipPath><rect fill="#000" clip-path="url(#c)"/></svg>`, theme), null);
});

// ---- bright, but not white ------------------------------------------------------------------------

test('a cut-out portrait on a pale illustrated background (white and pastel shapes) is glare', () => {
  // as on webmd.com: 40% white, 25% pale lavender, a subject in the middle, a little of it at the edge
  const r = judge(48, 48, (x, y) => {
    if (box(x, y, 14, 10, 36, 48)) return [150 + noise(x, y), 110 + noise(y, x), 100];
    return (x + y) % 5 < 2 ? [214, 218, 250] : [255, 255, 255];
  });
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount >= 0.3 && r.amount < 0.7, `dimmed less than a pure white picture: ${r.amount}`);
});

test('a pale picture with no white in it at all (a pastel poster) is glare too, mildly', () => {
  const r = judge(48, 48, (x, y) => (box(x, y, 18, 18, 30, 30) ? [90, 60, 140] : [226, 222, 246]));
  assert.equal(r.kind, 'glare');
  assert.ok(r.amount <= 0.6, `amount ${r.amount}`);
});

test('a photo that is merely on the bright side is left alone', () => {
  // half pale sky-ish haze, half mid tones: no glare
  const r = judge(48, 48, (x, y) => (y < 20 ? [205 + (noise(x, y) >> 2), 215, 235] : [120 + noise(x, y), 130 + noise(y, x), 90]));
  assert.equal(r.kind, 'none');
});

// ---- drawings on transparency ---------------------------------------------------------------------
// A diagram saved without a background counts on the page behind it being paper.

// What a diagram looks like once reduced to a thumbnail: a few filled shapes, and around them
// thin outlines, arrows and lettering that have become see-through strokes.
const stroke = (x, y) => (x % 2 === 0 || y % 3 === 0 ? [10, 10, 10, 120] : [0, 0, 0, 0]);
const diagram = (x, y) => {
  if (box(x, y, 8, 10, 24, 30)) return [214, 228, 255]; // a pale blue panel
  if (box(x, y, 6, 8, 26, 32)) return [10, 10, 10, 130]; // its outline
  if (box(x, y, 34, 10, 40, 16) || box(x, y, 34, 22, 40, 28)) return [50, 108, 229]; // two blue icons
  if (box(x, y, 42, 10, 62, 16) || box(x, y, 42, 22, 60, 28) || box(x, y, 8, 36, 56, 44)) return stroke(x, y); // lettering
  return [0, 0, 0, 0];
};

test('a colored diagram on transparency, with black lettering, needs its paper back', () => {
  const r = judge(64, 48, diagram);
  assert.equal(r.kind, 'paper');
});

test('a black thing cut out of its photo needs paper too - and is not flipped into a white one', () => {
  // a black computer mouse: solid, shaded from near-black to dark gray, a soft outline only
  const r = judge(64, 48, (x, y) => {
    const d = Math.hypot((x - 32) / 20, (y - 24) / 14);
    if (d > 1) return [0, 0, 0, 0];
    const v = 20 + Math.round(70 * (1 - d)) + (noise(x, y) >> 2);
    return [v, v, v + 3, d > 0.93 ? 150 : 255];
  });
  assert.equal(r.kind, 'paper');
});

test('a product in ordinary colors cut out of its photo is left alone', () => {
  // a phone render: mid-gray body, colorful screen, a dark camera bump
  const r = judge(64, 48, (x, y) => {
    if (!box(x, y, 20, 4, 44, 44)) return [0, 0, 0, 0];
    if (box(x, y, 23, 7, 30, 13)) return [25, 25, 28];
    if (box(x, y, 22, 14, 42, 42)) return [90 + x * 2, 120 + y, 200 - y];
    return [150 + (noise(x, y) >> 1), 152, 158];
  });
  assert.equal(r.kind, 'none');
});

test('a cut-out photo on transparency is not a diagram, however dark parts of it are', () => {
  // a product shot: smooth shading, hundreds of colors, a black sole
  const r = judge(64, 48, (x, y) => {
    if (!box(x, y, 10, 6, 54, 44)) return [0, 0, 0, 0];
    if (y > 38) return [18 + (noise(x, y) >> 2), 18, 20];
    return [120 + x + noise(x, y), 60 + y * 2 + (noise(y, x) >> 1), 40 + ((x * y) % 60)];
  });
  assert.equal(r.kind, 'none');
});

test('...unless it is known to be a drawing (an svg)', () => {
  const stats = imagestats.measure(...bitmap(64, 48, (x, y) => {
    if (!box(x, y, 10, 6, 54, 44)) return [0, 0, 0, 0];
    if (y > 38) return [18 + (noise(x, y) >> 2), 18, 20];
    return [120 + x + noise(x, y), 60 + y * 2 + (noise(y, x) >> 1), 40 + ((x * y) % 60)];
  }));
  assert.equal(imagestats.classify(stats, { drawing: true }).kind, 'paper');
});

test('a black-and-white drawing on transparency (lines, white boxes) is simply flipped', () => {
  const r = judge(64, 48, (x, y) => {
    if (box(x, y, 10, 10, 26, 22)) return [255, 255, 255]; // a white box
    if (box(x, y, 8, 8, 28, 24)) return [0, 0, 0, 140]; // its frame
    if (box(x, y, 30, 12, 60, 20) || box(x, y, 12, 28, 58, 40)) return stroke(x, y); // lettering, lines
    return [0, 0, 0, 0];
  });
  assert.equal(r.kind, 'glyph');
});

test('a black-and-white photo cut out on transparency is not flipped into a negative', () => {
  const r = judge(64, 48, (x, y) => {
    if (!box(x, y, 10, 6, 54, 44)) return [0, 0, 0, 0];
    const v = 30 + ((x * 7 + y * 13) % 200);
    return [v, v, v];
  });
  assert.equal(r.kind, 'none');
});

test('a light drawing on transparency (white lines, pale fills) is already fine on a dark page', () => {
  const r = judge(64, 48, (x, y) => (box(x, y, 8, 8, 40, 30) ? [230, 240, 255] : box(x, y, 42, 12, 60, 14) ? [255, 255, 255] : [0, 0, 0, 0]));
  assert.equal(r.kind, 'none');
});

// ---- cut-outs that are dark, but not line art ----------------------------------------------------------

test('a flat dark-red shape on transparency is not a glyph: flipping it would turn it pink', () => {
  const r = judge(64, 48, (x, y) => (Math.hypot((x - 32) / 22, (y - 24) / 16) <= 1 ? [120, 12, 20] : [0, 0, 0, 0]));
  assert.notEqual(r.kind, 'glyph');
});

test('a person cut out of a photo, dark hair and trousers and all, is not something to put on paper', () => {
  // about 40% of it dark; a bright face and jersey
  const r = judge(64, 48, (x, y) => {
    if (!box(x, y, 22, 2, 42, 46)) return [0, 0, 0, 0];
    if (y < 10) return [30 + (noise(x, y) >> 2), 22, 18]; // hair
    if (y < 18) return [224, 172 + (noise(x, y) >> 2), 140]; // face
    if (y < 34) return [200 + (noise(y, x) >> 1), 40, 50]; // jersey
    return [28, 30 + (noise(x, y) >> 2), 44]; // trousers
  });
  assert.equal(r.kind, 'none');
});

test('paper says why: lettering on a drawing, or a thing that is dark nearly all over', () => {
  assert.equal(judge(64, 48, diagram).why, 'ink');
  const mouse = judge(64, 48, (x, y) => {
    const d = Math.hypot((x - 32) / 20, (y - 24) / 14);
    if (d > 1) return [0, 0, 0, 0];
    const v = 20 + Math.round(70 * (1 - d)) + (noise(x, y) >> 2);
    return [v, v, v + 3, d > 0.93 ? 150 : 255];
  });
  assert.equal(mouse.kind, 'paper');
  assert.equal(mouse.why, 'dark');
});

// ---- logos: a mark in color next to lettering in black, nothing behind them ----------------------------

const wordmark = (x, y) => {
  if (box(x, y, 4, 8, 24, 28)) return [22, 163, 148, 255]; // the mark, teal
  // the lettering: thin black strokes, as letters are at this size
  if (box(x, y, 32, 10, 90, 26) && (x - 32) % 5 < 2) return [14, 14, 18, 255];
  return [0, 0, 0, 0];
};

test('a logo made of a colored mark and black lettering has its lettering lifted, not the whole picture flipped', () => {
  const r = judge(96, 36, wordmark);
  assert.equal(r.kind, 'lift');
});

test('...but a diagram with pale boxes keeps its paper, a plain dark glyph is still flipped, and photos are left alone', () => {
  assert.equal(judge(64, 48, diagram).kind, 'paper');
  assert.equal(judge(96, 48, (x, y) => (box(x, y, 10, 14, 86, 34) ? [12, 12, 12, 255] : [0, 0, 0, 0])).kind, 'glyph');
  // a logo all in color: nothing dark to lift
  assert.equal(judge(96, 48, (x, y) => (box(x, y, 10, 14, 86, 34) ? [230, 60, 40, 255] : [0, 0, 0, 0])).kind, 'none');
  // a person cut out of a photo: black hair and a jacket are not lettering
  const person = judge(64, 48, (x, y) => {
    if (!box(x, y, 22, 2, 42, 46)) return [0, 0, 0, 0];
    if (y < 10) return [22 + (noise(x, y) >> 2), 20, 18]; // hair
    if (y < 18) return [224, 172 + (noise(x, y) >> 2), 140]; // face
    return [200 + (noise(y, x) >> 1), 40 + (noise(x, y) >> 1), 50 + (noise(x + 3, y) >> 1)]; // jersey
  });
  assert.equal(person.kind, 'none');
});

test('the filter that lifts dark, colorless ink is a self-contained svg filter', () => {
  const f = imagestats.liftFilter([232, 232, 232]);
  assert.match(f, /^url\("data:image\/svg\+xml,/);
  assert.match(decodeURIComponent(f), /<feMerge>/);
});

test('black that is a color of the design, not lettering, is left alone: a round flag, a black badge with a mark on it', () => {
  // black, red, gold in a circle (the corners are empty)
  const flag = judge(48, 48, (x, y) => (Math.hypot(x - 24, y - 24) > 23 ? [0, 0, 0, 0] : y < 16 ? [10, 10, 10, 255] : y < 32 ? [221, 0, 0, 255] : [255, 206, 0, 255]));
  assert.notEqual(flag.kind, 'lift');
  // a black rounded badge with a colored mark inside
  const badge = judge(96, 48, (x, y) => (!box(x, y, 6, 6, 90, 42) ? [0, 0, 0, 0] : box(x, y, 16, 16, 40, 32) ? [235, 80, 20, 255] : [8, 8, 8, 255]));
  assert.notEqual(badge.kind, 'lift');
});

// ---- screenshots: a second look at full size -----------------------------------------------------
// At thumbnail size a screenshot of a light app and a product on a white backdrop are the same
// thing: mostly white. At full size they are not: one is flat fills with lines of lettering,
// the other shading and grain.

// lines of "lettering": strokes two pixels wide, in words, a line every 22 rows
const lettering = (x, y, ink = [20, 20, 20], paper = [255, 255, 255]) => {
  const row = y % 22;
  const col = x % 70;
  return x > 12 && row >= 6 && row < 16 && col < 52 && col % 5 < 2 ? ink : paper;
};
const looks = (w, h, at) => imagestats.screenlike(imagestats.bands(w, h).map(([sx, sy, sw, sh]) => imagestats.detail(...bitmap(sw, sh, (x, y) => at(x + sx, y + sy)))));

test('a second look takes three strips of the picture at full size, and none of a small one', () => {
  const bands = imagestats.bands(1179, 2556);
  assert.equal(bands.length, 3);
  for (const [sx, sy, sw, sh] of bands) {
    assert.equal(sx, 0);
    assert.equal(sw, 1179);
    assert.ok(sy >= 0 && sy + sh <= 2556 && sh >= 200 && sw * sh <= 800000, `${sy} ${sh}`);
  }
  assert.ok(bands[0][1] + bands[0][3] <= bands[1][1] && bands[1][1] + bands[1][3] <= bands[2][1], 'they do not overlap');
  assert.deepEqual(imagestats.bands(120, 90), []);
});

test('flat paper with lines of lettering on it looks like a screenshot', () => {
  assert.equal(looks(400, 600, (x, y) => lettering(x, y)), true);
});

test('...also with bubbles in color and in gray, lettering light or dark on them', () => {
  assert.equal(looks(400, 600, (x, y) => {
    if (box(x, y, 150, 40, 390, 240)) return lettering(x, y, [255, 255, 255], [11, 132, 254]);
    if (box(x, y, 10, 260, 250, 420)) return lettering(x, y, [0, 0, 0], [233, 233, 235]);
    return y > 430 ? lettering(x, y) : [255, 255, 255];
  }), true);
});

test('...and when it has been through a lossy format: a little grain around the letters', () => {
  assert.equal(looks(400, 600, (x, y) => {
    const [v] = lettering(x, y);
    const near = lettering(x + 1, y)[0] !== v || lettering(x - 1, y)[0] !== v || lettering(x, y + 1)[0] !== v;
    const g = near ? (noise(x, y) >> 1) - 8 : 0;
    return [v + g, v + g, v + g].map((c) => Math.max(0, Math.min(255, c)));
  }), true);
});

test('a product on a white backdrop does not: shading and grain, no lines of lettering', () => {
  assert.equal(looks(400, 600, (x, y) => (box(x, y, 90, 120, 310, 520) ? [40 + (y >> 2) + noise(x, y), 60 + (x >> 3) + noise(y, x), 120 + noise(x + 3, y)] : [255, 255, 255])), false);
});

test('nor does a scanned page: lettering, but on paper with grain all over', () => {
  assert.equal(looks(400, 600, (x, y) => lettering(x, y).map((c) => Math.max(0, Math.min(255, c - 14 + noise(x, y))))), false);
});

test('nor a page of line art (a comic): ink from top to bottom, not in lines of lettering', () => {
  assert.equal(looks(400, 600, (x, y) => ((x + y) % 6 < 2 || box(x, y, 120, 200, 300, 420) ? [0, 0, 0] : [255, 255, 255])), false);
});

test('nor a picture that is all but empty', () => {
  assert.equal(looks(400, 600, (x, y) => (box(x, y, 180, 280, 220, 320) ? [233, 233, 235] : [255, 255, 255])), false);
  assert.equal(imagestats.screenlike([]), false);
});

test('glare that looks like a screenshot says so; other verdicts never do', () => {
  const page = (screen) => imagestats.classify({ ...imagestats.measure(...bitmap(48, 48, (x, y) => (y % 6 === 2 && x > 4 && x < 44 ? [20, 20, 20] : [255, 255, 255]))), screen });
  assert.equal(page(true).kind, 'glare');
  assert.equal(page(true).screen, true);
  assert.equal(page(false).screen, undefined);
  assert.equal(page(undefined).screen, undefined);
  const photo = imagestats.classify({ ...imagestats.measure(...bitmap(48, 36, (x, y) => [40 + noise(x, y), 70 + noise(y, x), 35 + (noise(x + 7, y) >> 1)])), screen: true });
  assert.equal(photo.kind, 'none');
  assert.equal(photo.screen, undefined);
});

test('the filter that turns a light screenshot dark is a self-contained svg filter, built from the two colors', () => {
  const f = imagestats.flipFilter([23, 23, 23], [232, 232, 232]);
  assert.match(f, /^url\("data:image\/svg\+xml,[^"]+#f"\)$/);
  const svg = decodeURIComponent(f.slice(5, -2));
  assert.match(svg, /<filter id="f"[^>]*color-interpolation-filters="sRGB"/);
  // white comes out as the surface, black as the ink: out = ink + (surface - ink) * in
  assert.match(svg, /slope="-0\.82" intercept="0\.91"/);
  assert.notEqual(f, imagestats.flipFilter([0, 0, 0], [232, 232, 232]));
});

// ---- a flat black shape with nothing behind it: a logo, or a black thing cut out of its photo? ----

const tee = (x, y, w, h) => box(x, y, w * 0.2, h * 0.15, w * 0.8, h * 0.9);

test('a second look is taken at pictures big enough to be one, at a size that keeps their grain', () => {
  assert.deepEqual(imagestats.closeUp(1200, 1200), [512, 512]);
  assert.deepEqual(imagestats.closeUp(300, 200), [300, 200]);
  assert.deepEqual(imagestats.closeUp(2000, 500), [512, 128]);
  assert.equal(imagestats.closeUp(96, 48), null);
  assert.equal(imagestats.closeUp(40, 400), null);
});

test('a photo of a black thing has grain all over it; a logo in flat ink has none', () => {
  const photo = bitmap(300, 300, (x, y) => (tee(x, y, 300, 300) ? [28 + (noise(x, y) >> 3), 28 + (noise(x, y) >> 3), 30, 255] : [0, 0, 0, 0]));
  assert.equal(imagestats.shaded(...photo), true);
  const logo = bitmap(300, 300, (x, y) => (tee(x, y, 300, 300) ? [12, 12, 12, 255] : [0, 0, 0, 0]));
  assert.equal(imagestats.shaded(...logo), false);
  // saved lossy, a logo has a speck here and there
  const lossy = bitmap(300, 300, (x, y) => (tee(x, y, 300, 300) ? [12 + (noise(x, y) === 7 ? 2 : 0), 12, 12, 255] : [0, 0, 0, 0]));
  assert.equal(imagestats.shaded(...lossy), false);
  // two flat inks side by side are still flat
  const twoTone = bitmap(300, 300, (x, y) => (tee(x, y, 300, 300) ? (x < 150 ? [12, 12, 12, 255] : [60, 60, 60, 255]) : [0, 0, 0, 0]));
  assert.equal(imagestats.shaded(...twoTone), false);
  // too little of it solid to tell
  assert.equal(imagestats.shaded(...bitmap(100, 100, (x, y) => (box(x, y, 0, 0, 5, 5) ? [noise(x, y), 0, 0, 255] : [0, 0, 0, 0]))), false);
});

test('a flat black cut-out with grain is a thing (paper), without it a logo (flipped)', () => {
  const stats = imagestats.measure(...bitmap(64, 64, (x, y) => (tee(x, y, 64, 64) ? [28, 28, 30, 255] : [0, 0, 0, 0])));
  assert.equal(imagestats.classify(stats).kind, 'glyph');
  assert.equal(imagestats.classify({ ...stats, shaded: false }).kind, 'glyph');
  const thing = imagestats.classify({ ...stats, shaded: true });
  assert.equal(thing.kind, 'paper');
  assert.equal(thing.why, 'dark');
});
