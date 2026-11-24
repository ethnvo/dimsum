// Images used as CSS backgrounds. The color engine asks, for every rule (or inline style)
// whose background is a single image, "what should this be instead?":
//   a light texture or photo  ->  the same image under a translucent dark wash
//   a dark icon on transparency -> a light copy of it (svg recolored as text, bitmaps repainted)
//   anything else              ->  leave it
// Answers take a moment (the image has to be looked at), so the first reply is often
// "don't know yet" and the caller is called back to try again.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color, imagestats } = D;

  const MAX_SIDE = 512; // bitmaps larger than this are not icons
  const MAX_SVG = 120000;
  const MAX_ENTRIES = 600;
  const PSEUDO = /::?(?:before|after|marker|placeholder|selection|first-letter|first-line|backdrop|file-selector-button)\b/gi;

  let theme = null;
  let rechecks = 0;
  let recheckTimer = 0;
  // url -> { state: 'idle' | 'pending' | 'ready', verdict, flip, flipKey, late: callbacks, selectors }
  const entries = new Map();

  // Only images some element actually uses are worth fetching.
  function inUse(selector) {
    if (selector == null) return true;
    try {
      return !!document.querySelector(selector.replace(PSEUDO, ''));
    } catch {
      return false;
    }
  }

  function wash(url, amount) {
    const [r, g, b] = color.transform('bg', [255, 255, 255, 1], theme).map(Math.round);
    const c = `rgba(${r}, ${g}, ${b}, ${+Math.min(0.9, 0.32 + 0.58 * amount).toFixed(2)})`;
    return `linear-gradient(${c}, ${c}), url("${url.replace(/["\\]/g, '\\$&')}")`;
  }

  function svgSourceOf(url) {
    const m = /^data:image\/svg\+xml([^,]*),(.*)$/is.exec(url);
    if (!m) return null;
    try {
      return /;base64/i.test(m[1]) ? atob(m[2]) : decodeURIComponent(m[2]);
    } catch {
      return null;
    }
  }

  async function repaint(url) {
    const im = new Image();
    im.src = url;
    await im.decode();
    const w = im.naturalWidth;
    const h = im.naturalHeight;
    if (!w || !h || Math.max(w, h) > MAX_SIDE) return null;
    const canvas = new OffscreenCanvas(w, h);
    const pen = canvas.getContext('2d');
    pen.drawImage(im, 0, 0);
    const pixels = pen.getImageData(0, 0, w, h); // throws for images from other origins
    imagestats.lighten(pixels.data, theme);
    pen.putImageData(pixels, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }

  // A data: url holding a light version of the dark glyph at `url`, or null.
  async function lightCopy(url) {
    try {
      let svg = svgSourceOf(url);
      if (svg === null && /\.svgz?(?:[?#]|$)/i.test(url)) svg = ((await D.bridge.analyze(url)) || {}).svg || null;
      if (svg && svg.length <= MAX_SVG) {
        const out = imagestats.recolorSvg(svg, theme);
        if (out) return `data:image/svg+xml,${encodeURIComponent(out)}`;
      }
      try {
        return await repaint(url);
      } catch {
        return /^https?:/i.test(url) ? await D.bridge.flip(url, theme) : null;
      }
    } catch {
      return null;
    }
  }

  function fire(e) {
    const fns = [...e.late];
    e.late.clear();
    for (const fn of fns) fn();
  }

  function begin(url, e) {
    e.state = 'pending';
    const done = (verdict) => {
      e.verdict = verdict;
      e.state = 'ready';
      fire(e);
    };
    D.images.judgeUrl(url).then(done, () => done({ kind: 'none', amount: 0 }));
  }

  function armRecheck() {
    if (recheckTimer || rechecks >= 4) return;
    recheckTimer = setTimeout(() => {
      recheckTimer = 0;
      rechecks++;
      let waiting = false;
      for (const [url, e] of entries) {
        if (e.state !== 'idle') continue;
        let used = false;
        for (const sel of e.selectors) {
          if (inUse(sel)) {
            used = true;
            break;
          }
        }
        if (used) begin(url, e);
        else waiting = true;
      }
      if (waiting) armRecheck();
    }, 1500 * (rechecks + 1));
  }

  // What `background-image: url(<url>)` should become:
  //   a string    - the replacement value
  //   null        - nothing, leave it
  //   undefined   - not known yet; `onLate` is called when asking again will give an answer
  // `selector` is the rule's selector (null when an element is known to use the image).
  function fixFor(url, selector, onLate) {
    if (!theme) return null;
    let e = entries.get(url);
    if (!e) {
      if (entries.size >= MAX_ENTRIES) return null;
      entries.set(url, (e = { state: 'idle', verdict: null, flip: null, flipKey: '', late: new Set(), selectors: new Set() }));
    }
    if (e.state === 'ready') {
      const v = e.verdict;
      if (v.kind === 'glare') return wash(url, v.amount);
      if (v.kind !== 'glyph') return null;
      if (e.flipKey === theme.key) return e.flip;
      if (onLate) e.late.add(onLate);
      if (e.flipKey !== 'pending') {
        e.flipKey = 'pending';
        const forTheme = theme;
        lightCopy(url).then((data) => {
          e.flip = data ? `url("${data}")` : null;
          e.flipKey = forTheme.key;
          fire(e);
        });
      }
      return undefined;
    }
    if (onLate) e.late.add(onLate);
    if (e.state === 'idle') {
      if (/^data:/i.test(url) || inUse(selector)) begin(url, e);
      else {
        e.selectors.add(selector);
        armRecheck();
      }
    }
    return undefined;
  }

  D.bgimages = {
    fixFor,
    setTheme(next) {
      theme = next;
    },
  };
})();
