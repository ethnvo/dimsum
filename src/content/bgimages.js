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

  const MAX_PIXELS = 1200000; // bitmaps larger than this are not icons (a strip of animation frames can be tall)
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

  function washOf(url, alpha) {
    const [r, g, b] = color.transform('bg', [255, 255, 255, 1], theme).map(Math.round);
    const c = `rgba(${r}, ${g}, ${b}, ${+alpha.toFixed(2)})`;
    return `linear-gradient(${c}, ${c}), url("${url.replace(/["\\]/g, '\\$&')}")`;
  }
  const wash = (url, amount) => washOf(url, Math.min(0.9, 0.32 + 0.58 * amount));
  // how strong a wash a picture of this lightness needs for light text to be read on it
  const washFor = (light) => Math.max(0.3, Math.min(0.75, 1 - 0.36 / light));

  // Does anything this rule paints the picture behind carry words that we turned light? (Then a
  // bright picture behind them has to go dark. Words the site made light itself, words with a
  // backing of their own and words that only stand next to the picture do not count.)
  function holdsOurText(selector, el) {
    if (el) return D.images.hasOurText(el);
    if (selector == null) return false;
    try {
      let seen = 0;
      for (const match of document.querySelectorAll(selector.replace(PSEUDO, ''))) {
        if (D.images.hasOurText(match)) return true;
        if (++seen >= 4) break;
      }
    } catch {
      /* not a selector we can ask about */
    }
    return false;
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
    if (!w || !h || w * h > MAX_PIXELS) return null;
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
  function fixFor(url, selector, onLate, el) {
    if (!theme) return null;
    let e = entries.get(url);
    if (!e) {
      if (entries.size >= MAX_ENTRIES) return null;
      entries.set(url, (e = { state: 'idle', verdict: null, flip: null, flipKey: '', late: new Set(), selectors: new Set() }));
    }
    if (e.state === 'ready') {
      const v = e.verdict;
      if (v.kind === 'glare') return wash(url, v.amount);
      // an ordinary photo, but a bright one, with words on it
      if (v.kind === 'none') return v.light >= 0.5 && D.engine.isActive() && holdsOurText(selector, el) ? washOf(url, washFor(v.light)) : null;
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

  // ---- pictures whose address sits in a variable ------------------------------------------------
  // background-image: var(--hero), with --hero set on the element by the site's content system.
  // Nothing in the stylesheet says which picture that is; it has to be looked up on the
  // elements themselves, once they are there. A bright one with words on it gets a dark wash
  // laid over it from the inside (an inset shadow sits above the background and below the
  // content, and does not care which picture the variable names at which window width).
  const { scopes } = D;
  const watched = new Map(); // selector -> 'new' (no element with a picture seen yet) | 'asked'
  let washes = null;
  let surveys = 0;
  let surveyTimer = 0;
  scopes.addProvider((scope) => (washes && scope === document ? [washes] : null));

  function watch(selector) {
    if (watched.has(selector) || watched.size >= 300 || PSEUDO.test(selector)) return void (PSEUDO.lastIndex = 0);
    watched.set(selector, 'new');
    surveys = 0;
    armSurvey();
  }
  function armSurvey() {
    if (surveyTimer || surveys >= 5) return;
    surveyTimer = setTimeout(() => {
      surveyTimer = 0;
      surveys++;
      survey();
      if ([...watched.values()].includes('new')) armSurvey();
    }, 400 * 2 ** surveys);
  }
  // for use inside a double-quoted CSS string: quotes, backslashes and every control character
  const quote = (text) => text.replace(/["\\]/g, '\\$&').replace(/[\x00-\x1f\x7f]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `);
  const judged = new Set(); // selectors (narrowed to one element's style text where that names the picture) already dealt with

  // An inset wash over the picture behind `target`, on top of whatever shadow the page gave it.
  function washRule(target, el, light) {
    const [cr, cg, cb] = color.transform('bg', [255, 255, 255, 1], theme).map(Math.round);
    const own = getComputedStyle(el).boxShadow;
    const wash = `inset 0 0 0 200vmax rgba(${cr}, ${cg}, ${cb}, ${+washFor(light || 0.9).toFixed(2)})`;
    return `${target}{box-shadow:${wash}${own && own !== 'none' ? `, ${own}` : ''} !important}`;
  }
  function addWash(rule) {
    washes ||= scopes.createSheet();
    try {
      washes.insertRule(rule, washes.cssRules.length);
      scopes.apply(document);
    } catch {
      /* a selector that only works where it was written (nesting): let it be */
    }
  }
  const isBright = (v) => v.kind === 'glare' || (v.kind === 'none' && v.light >= 0.5);

  function survey() {
    if (!theme || !D.engine.isActive()) return;
    for (const [selector, state] of watched) {
      if (state !== 'new') continue;
      let els;
      try {
        els = document.querySelectorAll(selector);
      } catch {
        watched.set(selector, 'asked');
        continue;
      }
      // the elements this rule paints a picture behind (a sample of them)
      const framed = [];
      for (const el of els) {
        if (framed.length >= 8) break;
        const r = el.getBoundingClientRect();
        if (r.width < 120 || r.height < 20 || r.width * r.height < 6000) continue; // (an icon, not a backdrop)
        const m = /^url\("([^"]+)"\)$/.exec(getComputedStyle(el).backgroundImage);
        if (m) framed.push({ el, url: m[1] });
      }
      if (!framed.length) continue;
      // (asked again at the next survey for as long as something here could still get words
      // of ours: pictures are often there before their captions)
      let open = false;
      const forTheme = theme;
      const live = () => theme === forTheme && D.engine.isActive();
      // The same class often frames a different picture on every element, each named in that
      // element's own style attribute (or the element has an id): then each gets its own answer.
      // Otherwise the answer is for the rule as a whole - and only if it holds for every
      // element looked at.
      const shared = [];
      for (const { el, url } of framed) {
        const own = el.getAttribute('style');
        const mark = own && own.includes('url(') && own.length < 2000 ? `[style="${quote(own)}"]` : el.id ? `#${CSS.escape(el.id)}` : null;
        if (!mark) {
          shared.push({ el, url });
          continue;
        }
        const target = `:is(${selector})${mark}`;
        if (judged.has(target)) continue;
        if (!D.images.hasOurText(el)) {
          open = true;
          continue;
        }
        judged.add(target);
        D.images.judgeUrl(url).then((v) => live() && isBright(v) && addWash(washRule(target, el, v.light)));
      }
      const whole = shared.length > 0 && !judged.has(selector) && shared.every(({ el }) => D.images.hasOurText(el));
      if (shared.length && !judged.has(selector) && !whole) open = true;
      if (!open) watched.set(selector, 'asked');
      if (!whole) continue;
      judged.add(selector);
      Promise.all(shared.map(({ url }) => D.images.judgeUrl(url))).then((verdicts) => {
        if (!live() || !verdicts.every(isBright)) return;
        addWash(washRule(`:is(${selector})`, shared[0].el, Math.max(...verdicts.map((v) => v.light || 0.9))));
      });
    }
  }
  function clear() {
    clearTimeout(surveyTimer);
    surveyTimer = 0;
    watched.clear();
    judged.clear();
    if (washes) washes.replaceSync('');
  }

  D.bgimages = {
    fixFor,
    watch,
    clear,
    setTheme(next) {
      if (theme && next && theme.key !== next.key) {
        // a new background color: the washes have to be mixed again
        for (const [selector, state] of watched) if (state !== 'new') watched.set(selector, 'new');
        judged.clear();
        if (washes) washes.replaceSync('');
        surveys = 0;
        armSurvey();
      }
      theme = next;
    },
  };
})();
