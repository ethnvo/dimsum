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

  // Lightness of the first opaque background at or under `el`'s position in the stack,
  // null when something we cannot judge (a photo, a video) covers the point.
  function backgroundUnder(els) {
    for (const el of els) {
      if (MEDIA.has(el.localName)) return null;
      const cs = getComputedStyle(el);
      const bg = parseComputed(cs.backgroundColor);
      if (bg && bg[3] >= 0.5) return lightness(bg);
      const image = cs.backgroundImage;
      if (image && image !== 'none') {
        const stops = [...image.matchAll(/rgba?\([^)]*\)/g)].map((m) => color.parse(m[0])).filter((c) => c && c[3] >= 0.5);
        if (stops.length) return stops.reduce((sum, c) => sum + lightness(c), 0) / stops.length;
        if (image.includes('url(')) return null;
      }
    }
    return undefined; // nothing painted here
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
    let fallback = canvas;
    let painted = 0; // how much of what we look at the page actually paints itself
    for (const el of [body, document.documentElement]) {
      if (!el) continue;
      const bg = parseComputed(getComputedStyle(el).backgroundColor);
      if (bg && bg[3] >= 0.5) {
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
          let L = backgroundUnder(els);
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
