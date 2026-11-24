// Is this page already dark on its own? Looks at what is actually painted: a grid of points
// across the viewport, the first real background under each, and the text color on top.
// Must be called with our own stylesheets switched off (see scopes.withoutUs).
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  const MEDIA = new Set(['img', 'video', 'canvas', 'picture', 'iframe', 'embed', 'object', 'svg', 'image']);
  const DARK_BELOW = 0.42; // OKLCH lightness
  const LIGHT_ABOVE = 0.62;
  let pen = null;

  // Computed colors come back as rgb()/rgba() for old syntaxes and as oklch()/color()/lab()
  // for new ones; a 1x1 canvas resolves whatever the browser can paint.
  function parseComputed(text) {
    if (!text) return null;
    const direct = color.parse(text);
    if (direct) return direct;
    try {
      pen ||= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = '#000';
      pen.fillStyle = text;
      pen.fillRect(0, 0, 1, 1);
      const d = pen.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch {
      return null;
    }
  }
  const lightness = (rgba) => color.toOklch(rgba[0], rgba[1], rgba[2])[0];

  // What an unpainted viewport shows: the browser's canvas color for the page's color scheme.
  function canvasLightness() {
    const scheme = (document.documentElement && getComputedStyle(document.documentElement).colorScheme) || 'normal';
    const dark = /\bdark\b/.test(scheme);
    const light = /\blight\b/.test(scheme);
    const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
    return dark && (!light || prefersDark) ? 0.18 : 1;
  }

  // How see-through an element is as a whole: its own opacity times its ancestors'.
  function opacityOf(el, memo) {
    let o = 1;
    for (let n = el; n && n.nodeType === 1 && o > 0.05; n = n.parentElement) {
      let own = memo.get(n);
      if (own === undefined) {
        own = parseFloat(getComputedStyle(n).opacity);
        if (!(own >= 0)) own = 1;
        memo.set(n, own);
      }
      o *= own;
    }
    return o;
  }

  // The color actually seen at a point, given the stack of elements there (top first):
  // layers are laid over one another the way the browser does it, so a see-through dark
  // backdrop over a white page comes out as the gray it looks like, not as "black".
  // Returns its lightness; null when something we cannot judge (a photo, a video) is in the
  // way; undefined when nothing at all is painted there.
  function backgroundUnder(els, behind, memo) {
    const seen = [0, 0, 0];
    let through = 1; // how much of what lies underneath still shows
    const finish = () => lightness([seen[0] + through * behind[0], seen[1] + through * behind[1], seen[2] + through * behind[2]]);
    for (const el of els) {
      if (MEDIA.has(el.localName)) return through > 0.5 ? null : finish();
      const cs = getComputedStyle(el);
      let c = parseComputed(cs.backgroundColor);
      let a = c ? c[3] : 0;
      if (a <= 0.02) {
        const image = cs.backgroundImage;
        if (!image || image === 'none') continue;
        const stops = [...image.matchAll(/rgba?\([^)]*\)/g)].map((m) => color.parse(m[0])).filter((x) => x && x[3] >= 0.5);
        if (!stops.length) {
          if (image.includes('url(')) return through > 0.5 ? null : finish();
          continue;
        }
        c = [0, 1, 2].map((i) => stops.reduce((sum, x) => sum + x[i], 0) / stops.length);
        a = 1;
      }
      a *= opacityOf(el, memo);
      if (a <= 0.02) continue;
      for (let i = 0; i < 3; i++) seen[i] += through * a * c[i];
      through *= 1 - a;
      if (through < 0.06) return finish();
    }
    return through === 1 ? undefined : finish();
  }

  // Only elements that actually show text tell us anything about the text color.
  function hasOwnText(el) {
    if (MEDIA.has(el.localName)) return false;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    }
    return false;
  }

  function sample() {
    const body = document.body;
    const canvas = canvasLightness();
    let dark = 0;
    let light = 0;
    let known = 0;
    const text = [];
    // the body's background fills the whole viewport even where the body box does not reach
    let behind = canvas < 0.5 ? [18, 18, 18] : [255, 255, 255]; // the browser's canvas color
    let fallback = canvas;
    let painted = 0; // how much of what we look at the page actually paints itself
    const memo = new Map();
    for (const el of [body, document.documentElement]) {
      if (!el) continue;
      const bg = parseComputed(getComputedStyle(el).backgroundColor);
      if (bg && bg[3] >= 0.5) {
        behind = bg.slice(0, 3);
        fallback = lightness(bg);
        painted++;
        break;
      }
    }
    const w = innerWidth;
    const h = innerHeight;
    if (body && w >= 40 && h >= 40) {
      for (const fx of [0.12, 0.37, 0.63, 0.88]) {
        for (const fy of [0.1, 0.35, 0.6, 0.85]) {
          const els = document.elementsFromPoint(w * fx, h * fy);
          let L = backgroundUnder(els, behind, memo);
          if (L === null) {
            painted++;
            continue;
          }
          if (L === undefined) L = fallback;
          else painted++;
          known++;
          if (L < DARK_BELOW) dark++;
          else if (L > LIGHT_ABOVE) light++;
          const top = els[0];
          if (top && hasOwnText(top)) {
            const c = parseComputed(getComputedStyle(top).color);
            if (c && c[3] >= 0.4) text.push(lightness(c));
          }
        }
      }
    }
    // A frame that paints no background at all shows whatever its host page has behind it:
    // only the host knows whether that is dark.
    if (!painted && window !== window.top) return 'bare';
    let verdict;
    if (!known) verdict = fallback < DARK_BELOW ? 'dark' : 'light';
    else verdict = dark / known >= 0.7 ? 'dark' : 'light';
    // A dark backdrop with dark text on it is not a dark theme, it is an unreadable page.
    if (verdict === 'dark' && text.length) {
      text.sort((a, b) => a - b);
      if (text[text.length >> 1] < 0.55) verdict = 'light';
    }
    return verdict;
  }

  // Lightness of whatever is painted behind `el`: the nearest ancestor with a real background,
  // else the page canvas. null when an image sits behind it and we cannot tell.
  function backdropOf(el, pageForcedDark) {
    for (let node = el.parentNode; node; node = node.parentNode || node.host) {
      if (node.nodeType !== 1) continue;
      const cs = getComputedStyle(node);
      const bg = parseComputed(cs.backgroundColor);
      if (bg && bg[3] >= 0.5) return lightness(bg);
      const image = cs.backgroundImage;
      if (image && image !== 'none') {
        const stops = [...image.matchAll(/rgba?\([^)]*\)/g)].map((m) => color.parse(m[0])).filter((c) => c && c[3] >= 0.5);
        if (stops.length) return stops.reduce((sum, c) => sum + lightness(c), 0) / stops.length;
        return null;
      }
    }
    return pageForcedDark ? 0.18 : canvasLightness();
  }

  D.detect = { sample, parseComputed, lightness, backdropOf };
})();
