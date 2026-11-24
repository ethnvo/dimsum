// Looks at a small RGBA thumbnail of an image and decides what, if anything, a dark page
// should do about it. Pure math: runs in pages (for images they may read) and in the
// background worker (for images on other origins).
//
//   glare - mostly near-white: a product shot on a studio background, a scanned page, a
//           light-UI screenshot. Gets dimmed, more so the more white it has.
//   glyph - dark, colorless shapes on transparency: a black logo, an icon, a formula.
//           Invisible on a dark page, so it gets flipped to light.
//   none  - photos, colorful art, anything already fine. Never touched.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  const SIDE = 48; // thumbnails are at most SIDE px on their longer side

  function measure(data, w, h) {
    const total = w * h;
    let opaque = 0, transparent = 0, light = 0, dark = 0, sumL = 0, sumC = 0;
    let edge = 0, edgeLight = 0;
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
        if (a < 128) continue; // soft anti-aliased fringe: neither here nor there
        const [L, C] = color.toOklch(data[i], data[i + 1], data[i + 2]);
        opaque++;
        sumL += L;
        sumC += C;
        const isLight = L > 0.92 && C < 0.03;
        if (isLight) {
          light++;
          if (onEdge) edgeLight++;
        } else if (L < 0.4) dark++;
      }
    }
    return {
      total,
      opaque,
      transparentFrac: total ? transparent / total : 1,
      lightFrac: total ? light / total : 0,
      darkFrac: opaque ? dark / opaque : 0,
      meanL: opaque ? sumL / opaque : 0,
      meanC: opaque ? sumC / opaque : 0,
      edgeLight: edge ? edgeLight / edge : 0,
    };
  }

  function classify(s) {
    const none = { kind: 'none', amount: 0 };
    if (!s || s.opaque < 8) return none;
    if (s.transparentFrac >= 0.15) {
      return s.darkFrac >= 0.6 && s.meanL < 0.4 && s.meanC <= 0.08 ? { kind: 'glyph', amount: 1 } : none;
    }
    // White all around the frame with a real share of the picture, or simply mostly white.
    if ((s.edgeLight >= 0.6 && s.lightFrac >= 0.22) || s.lightFrac >= 0.5) return { kind: 'glare', amount: +s.lightFrac.toFixed(2) };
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

  D.imagestats = { measure, classify, fit, lighten, recolorSvg, SIDE };
})();
