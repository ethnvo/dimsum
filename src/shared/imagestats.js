// Looks at a small RGBA thumbnail of an image and decides what, if anything, a dark page
// should do about it. Pure math: runs in pages (for images they may read) and in the
// background worker (for images on other origins).
//
//   glare - mostly near-white: a product shot on a studio background, a scanned page, a
//           light-UI screenshot. Gets dimmed, more so the more white it has. One that at
//           full size turns out to be a screenshot (`screen`: flat fills and lines of
//           lettering, see detail()) is turned dark instead: paper dark, lettering light.
//   glyph - dark, colorless shapes on transparency: a black logo, an icon, a formula.
//           Invisible on a dark page, so it gets flipped to light.
//   none  - photos, colorful art, anything already fine. Never touched.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  const SIDE = 64; // thumbnails are at most SIDE px on their longer side

  // A filter that paints dark, colorless ink in the color `rgb` and leaves everything else as
  // it is (as a data: url, like dimFilter). How: one layer whose opacity is "how colorless"
  // (1 minus three times the differences between the channels), one whose opacity is "how
  // dark" (1 minus the sum of the channels); their product, steepened and cut to the shape of
  // the picture, laid over the picture.
  function liftFilter(rgb) {
    const [r, g, b] = rgb.map((v) => Math.round((v / 255) * 100) / 100);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">' +
      '<feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0  0 1 -1 0 0  -1 0 1 0 0  0 0 0 1 0" result="d"/>' +
      '<feColorMatrix in="d" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  -3 -3 -3 1 0" result="gray"/>' +
      `<feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 ${r}  0 0 0 0 ${g}  0 0 0 0 ${b}  -1.1 -1.1 -1.1 1 0" result="dark"/>` +
      '<feComposite in="gray" in2="dark" operator="arithmetic" k1="1" k2="0" k3="0" k4="0" result="both"/>' +
      '<feComponentTransfer in="both" result="mask"><feFuncA type="linear" slope="5" intercept="0"/></feComponentTransfer>' +
      '<feComposite in="mask" in2="SourceGraphic" operator="in" result="ink"/>' +
      '<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="ink"/></feMerge>' +
      '</filter></svg>';
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}#f")`;
  }

  function measure(data, w, h) {
    const total = w * h;
    // Visible pixels count by how opaque they are: at thumbnail size thin strokes are all
    // anti-aliasing, and would vanish if only fully opaque pixels counted.
    let ink = 0, transparent = 0, light = 0, pale = 0, dark = 0, black = 0, vivid = 0, soft = 0, sumL = 0, sumC = 0;
    let edge = 0, edgeLight = 0;
    const bins = new Map(); // how much ink there is of each (coarsely rounded) color
    let solidN = 0, solidL = 0, solidL2 = 0;
    const blackAt = new Uint8Array(total); // where the black ink is, to tell strokes from areas
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const a = data[i + 3];
        const onEdge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        if (onEdge) edge++;
        if (a < 30) {
          transparent++;
          continue;
        }
        const k = a / 255;
        const [L, C] = color.toOklch(data[i], data[i + 1], data[i + 2]);
        ink += k;
        sumL += L * k;
        sumC += C * k;
        if (L > 0.86 && C < 0.055) pale += k; // white, and the pastels next to it
        if (L < 0.45 && C < 0.06) {
          black += k; // black and dark gray: lettering, lines
          blackAt[y * w + x] = 1;
        }
        if (C >= 0.1) vivid += k; // in color, no doubt about it
        if (a <= 200) soft += k; // see-through ink: the edges of things, and all there is of thin lines
        if (a > 200) {
          solidN++;
          solidL += L;
          solidL2 += L * L;
          const bin = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
          bins.set(bin, (bins.get(bin) || 0) + 1);
        }
        if (L > 0.92 && C < 0.03) {
          light += k;
          if (onEdge) edgeLight += k;
        } else if (L < 0.4) dark += k;
      }
    }
    // Lettering and lines are strokes: hardly a black pixel with black on all four sides. A
    // black shape (a stripe of a flag, the plate of a badge, a head of hair) is mostly inside.
    let blackN = 0;
    let inside = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const at = y * w + x;
        if (!blackAt[at]) continue;
        blackN++;
        if (x > 0 && y > 0 && x < w - 1 && y < h - 1 && blackAt[at - 1] && blackAt[at + 1] && blackAt[at - w] && blackAt[at + w]) inside++;
      }
    }
    // A drawing is made of a handful of flat colors; a photo of hundreds, none of them common.
    // `flat`: the share of the (solid) picture painted in its three most common colors - colors
    // rounded coarsely, so that the blending a thumbnail brings does not split them up.
    let solid = 0;
    for (const n of bins.values()) solid += n;
    const top = [...bins.values()].sort((a, b) => b - a).slice(0, 3);
    const flat = solid ? top.reduce((sum, n) => sum + n, 0) / solid : 0;
    return {
      total,
      ink,
      flat,
      softFrac: ink ? soft / ink : 0,
      // how much the lightness of the solid parts varies: next to nothing for a logo in one
      // color, a good deal for anything with shading
      spreadL: solidN ? Math.sqrt(Math.max(0, solidL2 / solidN - (solidL / solidN) ** 2)) : 0,
      blackFrac: ink ? black / ink : 0,
      // how much of the black ink is stroke rather than area
      blackThin: blackN ? 1 - inside / blackN : 0,
      vividFrac: ink ? vivid / ink : 0,
      transparentFrac: total ? transparent / total : 1,
      lightFrac: total ? light / total : 0,
      paleFrac: total ? pale / total : 0,
      darkFrac: ink ? dark / ink : 0,
      meanL: ink ? sumL / ink : 0,
      meanC: ink ? sumC / ink : 0,
      edgeLight: edge ? edgeLight / edge : 0,
    };
  }

  // `hints.drawing`: known to be a drawing whatever it looks like (an svg).
  //
  // Pictures with nothing behind them count on the page being paper. On a dark page:
  //   glyph - line art or a logo in dark ink: flipped to light ink
  //   paper - anything else a dark page would swallow, in part (a diagram's black lettering)
  //           or nearly whole (a black product cut out of its photo): it gets a light backing
  // Every verdict also says how light the picture is on the whole (`light`, 0..1): a bright
  // one needs darkening wherever light text ends up on top of it, whatever its kind.
  function classify(s, hints) {
    const v = judge(s, hints);
    v.light = s ? +s.meanL.toFixed(2) : 0;
    if (v.kind === 'glare' && s.screen === true) v.screen = true;
    return v;
  }
  function judge(s, hints) {
    const none = { kind: 'none', amount: 0 };
    if (!s || s.ink < 3) return none;
    if (s.transparentFrac >= 0.15) {
      // Thin, see-through strokes make up much of a drawing reduced to a thumbnail; of a
      // cut-out photo they are only the outline.
      const lines = s.softFrac >= 0.18;
      const drawing = lines || !!(hints && hints.drawing);
      const oneTone = s.spreadL <= 0.04; // no shading: one flat color, or all thin strokes
      // A logo: a mark in color next to lettering in black - a handful of flat colors (an
      // illustration or a cut-out photo has many), the black in strokes (not a stripe of a
      // flag or the plate of a badge: there black is one of the colors), and nothing pale (a
      // pale box would be a diagram's, with the lettering written on it). Flipped, the mark
      // would change its colors; left alone, the lettering is lost on a dark page. Only the
      // dark, colorless ink is made light.
      if (s.blackFrac >= 0.2 && s.blackThin >= 0.6 && s.vividFrac >= 0.05 && s.paleFrac <= 0.02 && s.flat >= 0.75) return { kind: 'lift', amount: +s.blackFrac.toFixed(2) };
      // dark ink without much color to it: flipped, it reads as the same thing in light ink
      // (a dark red or navy shape would come out pink or sky blue)
      // (one flat tone is also what a black t-shirt cut out of its photo comes down to at this
      // size: `shaded`, from a look at it up close, tells the photo from the logo - see shaded())
      if (s.darkFrac >= 0.6 && s.meanL < 0.4 && s.meanC <= 0.08 && (lines || (oneTone && s.shaded !== true))) return { kind: 'glyph', amount: 1 };
      // black lines with gray or white fills and no color flip cleanly, white boxes and all
      if (lines && s.meanC <= 0.025 && s.darkFrac >= 0.2) return { kind: 'glyph', amount: 1 };
      // a drawing in colors, with black lettering or lines (which, reduced to a thumbnail, is
      // very little ink: where it is known to be a drawing, a trace of it is enough)
      if (drawing && s.blackFrac >= (hints && hints.drawing ? 0.008 : 0.03)) return { kind: 'paper', why: 'ink', amount: +s.blackFrac.toFixed(2) };
      // a thing that is dark nearly all over, cut out of its photo: a dark page swallows it whole
      // (one that is merely dark in parts - a person with dark hair - stands out well enough)
      if (s.darkFrac >= 0.6 && s.meanL < 0.4) return { kind: 'paper', why: 'dark', amount: +s.darkFrac.toFixed(2) };
      return none;
    }
    // White all around the frame with a real share of the picture, or simply mostly white.
    if ((s.edgeLight >= 0.6 && s.lightFrac >= 0.22) || s.lightFrac >= 0.5) return { kind: 'glare', amount: +s.lightFrac.toFixed(2) };
    // Not white, but pale nearly all over (an illustration on pastel shapes, a cut-out on a
    // tinted backdrop): glare as well, counted at half strength where it is not white.
    if (s.paleFrac >= 0.55 && s.meanL >= 0.78) return { kind: 'glare', amount: +(s.lightFrac + 0.5 * (s.paleFrac - s.lightFrac)).toFixed(2) };
    return none;
  }

  // Thumbnail dimensions for a w*h image.
  function fit(w, h) {
    const k = Math.min(1, SIDE / Math.max(w, h, 1));
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }

  // ---- making a dark glyph light (for icons used as CSS backgrounds) --------------------------

  // Applies the text conversion to every visible pixel, in place: dark turns light, light stays.
  function lighten(data, theme) {
    const seen = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      let out = seen.get(key);
      if (!out) {
        out = color.transform('fg', [data[i], data[i + 1], data[i + 2], 1], theme);
        if (seen.size < 8192) seen.set(key, out);
      }
      data[i] = Math.round(out[0]);
      data[i + 1] = Math.round(out[1]);
      data[i + 2] = Math.round(out[2]);
    }
  }

  const PAINT_ATTR = /(^|[\s"'])(fill|stroke|stop-color|flood-color|color)(\s*=\s*)(["'])([^"']*)\4/gi;
  const PAINT_CSS = /(^|[\s;{"'])(fill|stroke|stop-color|flood-color|color)(\s*:\s*)([^;"'}<>!]+)/gi;

  // Same thing for svg source: rewrites its paint colors as text, so the result stays a crisp
  // vector. Returns the new source, or null when there was nothing to change.
  function recolorSvg(text, theme) {
    // Inside <mask> and <clipPath>, black and white are transparency, not paint. Telling those
    // apart needs a real parser; the caller falls back to repainting the rendered pixels.
    if (/<(mask|clipPath)\b/i.test(text)) return null;
    const convert = (value) => {
      const rgba = color.parse(value);
      if (!rgba) return value; // none, currentColor, url(#gradient)...
      const out = color.transform('fg', rgba, theme);
      return out === rgba ? value : color.format(out);
    };
    let out = text
      .replace(PAINT_ATTR, (_, pre, name, eq, q, value) => `${pre}${name}${eq}${q}${convert(value)}${q}`)
      .replace(PAINT_CSS, (_, pre, name, colon, value) => `${pre}${name}${colon}${convert(value)}`);
    // shapes with no fill at all are black by default
    if (!/<svg\b[^>]*?\sfill\s*=/i.test(out)) out = out.replace(/<svg\b/i, `<svg fill="${color.format(color.transform('fg', [0, 0, 0, 1], theme))}"`);
    return out === text ? null : out;
  }

  // The filter for pictures with a glaring white background: it dims a pixel by how gray it is.
  // White, gray and black are multiplied by `white` (so shading stays exactly as it was, the
  // way brightness() keeps it); the more colorful a pixel, the less it is touched - a green
  // rug on white keeps its green while the white goes down.
  //   d = (R-G, G-B, B-R), negatives cut off: its channels add up to max(R,G,B) - min(R,G,B)
  //   u = min(1, 3 * that)                    0 for grays, 1 from a modest colorfulness on
  //   out = in * (white + (1 - white) * u)
  // Returned as a css url() of a data: document, so nothing has to be added to the page.
  function dimFilter(white) {
    const w = Math.round(white * 100) / 100;
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">' +
      '<feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0  0 1 -1 0 0  -1 0 1 0 0  0 0 0 0 1" result="d"/>' +
      '<feColorMatrix in="d" type="matrix" values="3 3 3 0 0  3 3 3 0 0  3 3 3 0 0  0 0 0 0 1" result="u"/>' +
      `<feComposite in="SourceGraphic" in2="u" operator="arithmetic" k1="${Math.round((1 - w) * 100) / 100}" k2="${w}" k3="0" k4="0"/>` +
      '</filter></svg>';
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}#f")`;
  }

  // ---- screenshots -----------------------------------------------------------------------------
  // A thumbnail cannot tell a screenshot of a light app from a product on a white backdrop:
  // both are mostly white. Full-size pixels can. A screenshot is flat fills with lines of
  // lettering on them; a photo is shading and grain. So a picture found glaring gets a second
  // look, at three strips of it in the size it was made in.

  // The strips of a w*h picture to look at, as [x, y, width, height]: the full width (lettering
  // may sit at either side), around 1/6, 1/2 and 5/6 of the height. None for a small picture.
  const BAND_PIXELS = 800000;
  function bands(w, h) {
    if (!(w >= 160 && h >= 120) || w > BAND_PIXELS / 8) return [];
    const bh = Math.max(8, Math.min(Math.floor(h / 3), Math.round(Math.max(240, w * 0.35)), Math.floor(BAND_PIXELS / w)));
    return [1 / 6, 1 / 2, 5 / 6].map((f) => [0, Math.max(0, Math.min(h - bh, Math.round(h * f - bh / 2))), w, bh]);
  }

  // What one strip is made of. Every pixel is compared with its neighbors to the left and above:
  //   weak   - the share that differ a little: shading, grain, the fringe of a letter
  //   strong - the share that differ a lot: the edge of a letter, of a line, of a shape
  // and every row is asked how many edges it crosses. Rows through a line of lettering cross
  // many, and such rows come in runs no taller than lettering is:
  //   lines    - the number of such runs
  //   textRows - the share of rows in them
  //   tallRows - the share of rows in runs too tall to be lettering (ink all the way down)
  function detail(data, w, h) {
    const L = new Float32Array(w * h);
    for (let i = 0, p = 0; p < w * h; i += 4, p++) L[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
    let weak = 0, strong = 0, n = 0;
    const busy = new Uint8Array(h);
    for (let y = 1; y < h; y++) {
      let edges = 0;
      let inEdge = false;
      for (let x = 2; x < w; x++) {
        const p = y * w + x;
        const d = Math.max(Math.abs(L[p] - L[p - 1]), Math.abs(L[p] - L[p - w]));
        n++;
        if (d > 0.12) strong++;
        else if (d > 0.012) weak++;
        const e = Math.abs(L[p] - L[p - 2]) > 0.15;
        if (e && !inEdge) edges++;
        inEdge = e;
      }
      busy[y] = edges >= 6 ? 1 : 0;
    }
    const tallest = Math.max(24, w * 0.07); // as tall as a line of lettering gets, headlines included
    let lines = 0, textRows = 0, tallRows = 0;
    for (let y = 0; y < h; y++) {
      if (!busy[y]) continue;
      let end = y;
      while (end < h && busy[end]) end++;
      const run = end - y;
      if (run > tallest) tallRows += run;
      else if (run >= 4) {
        lines++;
        textRows += run;
      }
      y = end;
    }
    return { weak: n ? weak / n : 0, strong: n ? strong / n : 0, lines, textRows: h ? textRows / h : 0, tallRows: h ? tallRows / h : 0 };
  }

  // Do these strips come from a screenshot (or anything made the same way: a document, a
  // table, a chart)? Little shading, and no more of it than the fringes of the letters
  // account for; lines of lettering, a few of them and covering a fair share of the rows;
  // hardly any ink that runs on from top to bottom.
  function screenlike(details) {
    if (!details || !details.length) return false;
    const mean = (k) => details.reduce((sum, d) => sum + d[k], 0) / details.length;
    const weak = mean('weak');
    return weak <= 0.25 && weak <= 4 * mean('strong') + 0.02 && mean('tallRows') <= 0.1 && mean('textRows') >= 0.1 && details.reduce((sum, d) => sum + d.lines, 0) >= 3;
  }

  // ---- a flat dark shape with nothing behind it: drawn, or cut out of a photo? ------------------
  //
  // A thumbnail cannot tell: a black t-shirt and a black logo are both one flat tone there. Up
  // close a photo has grain and shading all over - hardly two neighboring pixels are the same -
  // where ink that was drawn is the same from edge to edge (but for a speck here and there if it
  // was saved lossy).

  // The size to look at a w*h picture at, or null where it is too small to be a photo of a thing.
  function closeUp(w, h) {
    if (!(w >= 96 && h >= 96)) return null;
    const k = Math.min(1, 512 / Math.max(w, h));
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }
  // Is the solid part of this bitmap a photo? The share of pixels that differ from the one to
  // their left or the one above, among those where all three are solid.
  function shaded(data, w, h) {
    let n = 0, differ = 0;
    const row = w * 4;
    for (let y = 1; y < h; y++) {
      for (let x = 1; x < w; x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] < 250 || data[i - 1] < 250 || data[i - row + 3] < 250) continue;
        n++;
        if (data[i] !== data[i - 4] || data[i + 1] !== data[i - 3] || data[i + 2] !== data[i - 2] || data[i] !== data[i - row] || data[i + 1] !== data[i - row + 1] || data[i + 2] !== data[i - row + 2]) differ++;
      }
    }
    return n >= 400 && differ / n >= 0.1;
  }

  // The filter that turns a light screenshot dark: what has no color in it is flipped - white
  // comes out as `surface`, black as `ink`, grays in between - and what has color is kept. So
  // is anything without color that color closes in on (white lettering in a blue bubble: the
  // colored area is grown and shrunk again by a few pixels, which fills in the letters without
  // moving the bubble's edge).
  //   d = (R-G, G-B, B-R), negatives cut off: its channels add up to max(R,G,B) - min(R,G,B)
  //   u = how colorful, as an opacity; `keep` = the picture at that opacity, laid over the flip
  function flipFilter(surface, ink) {
    const funcs = ['R', 'G', 'B'].map((c, i) => `<feFunc${c} type="linear" slope="${+((surface[i] - ink[i]) / 255).toFixed(2)}" intercept="${+(ink[i] / 255).toFixed(2)}"/>`).join('');
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><filter id="f" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">' +
      '<feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0  0 1 -1 0 0  -1 0 1 0 0  0 0 0 1 0" result="d"/>' +
      '<feColorMatrix in="d" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  4 4 4 0 -0.25" result="u"/>' +
      '<feMorphology in="u" operator="dilate" radius="3" result="grown"/><feMorphology in="grown" operator="erode" radius="3" result="closed"/>' +
      '<feComposite in="SourceGraphic" in2="closed" operator="in" result="keep"/>' +
      `<feComponentTransfer in="SourceGraphic" result="flipped">${funcs}</feComponentTransfer>` +
      '<feMerge><feMergeNode in="flipped"/><feMergeNode in="keep"/></feMerge>' +
      '</filter></svg>';
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}#f")`;
  }

  D.imagestats = { measure, classify, fit, lighten, recolorSvg, dimFilter, liftFilter, flipFilter, bands, detail, screenlike, closeUp, shaded, SIDE };
})();
