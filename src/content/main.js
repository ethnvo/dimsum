// Boot and decisions for one frame: read the settings, work out whether this page needs us
// at all, and switch the engine on or off as the answer changes.
//
//   mode 'off'  - disabled globally or for this site: do nothing
//   mode 'on'   - the user said "always darken this site"
//   mode 'auto' - darken only if the page is not already dark by itself; keep checking,
//                 because sites switch themes without reloading
(() => {
  const D = globalThis.Dimsum;
  if (D.booted) return;
  D.booted = true;
  const { color, scopes, engine, detect, settings: S } = D;

  const isTop = window === window.top;
  const host = location.host;
  const topHost = (() => {
    if (isTop) return host;
    try {
      const ao = location.ancestorOrigins;
      if (ao && ao.length) return new URL(ao[ao.length - 1]).host;
    } catch {
      /* fall through */
    }
    return host;
  })();
  const SITE_KEY = S.siteKey(topHost);
  const VERDICT_KEY = host ? S.verdictKey(host) : null;
  const HINT_KEY = 'dimsum';

  let settings = S.DEFAULTS;
  let site = {};
  let cached = null; // stored verdict for this host
  let mode = 'off';
  let why = null; // when off: 'disabled' | 'site' | 'system'
  let theme = color.makeTheme();
  let active = false;
  let kind = null; // which engine is running: 'dynamic' | 'filter'
  let verdict = null;
  let veil = null;
  let veilTimer = 0;
  let loaded = document.readyState === 'complete';
  let flips = 0;
  let judgeTimer = 0;
  let lastReport = '';
  let lastLook = -1e9; // when the page was last looked at
  let gap = 1200; // least time between looks nobody asked for, while our sheets are on
  let hintGap = 1200; // ...and between looks prompted by something that smells like a theme switch
  let calm = 3000; // time between routine looks while they are off
  let judgePending = false;
  let lastFlip = -1e9;
  let looks = 0;
  let lookMs = 0;
  let expected = false; // the site just visibly switched themes: a changed verdict is no surprise
  let lastHint = -1e9; // when that last seemed to happen
  let changed = true; // the page's DOM changed since the last look
  let rootChanged = false; // ...or something on <html> or <body> did, which is where themes get switched
  let stirred = performance.now(); // when the page last loaded something or went somewhere
  let evidence = []; // weak refs to what made the page look light at the last look

  // ---- veil: an instant dark backdrop while the real work catches up ---------------------

  scopes.addProvider((scope) => (veil && scope === document ? [veil] : null));

  const veilCss = () => {
    const bg = color.format(color.transform('bg', [255, 255, 255, 1], theme));
    const fg = color.format(color.transform('fg', [0, 0, 0, 1], theme));
    return `:root{color-scheme:dark !important}html,body{background-color:${bg} !important;color:${fg} !important}`;
  };
  let veilKey = '';

  // (Like everything that changes colors under the page all at once, the veil goes up, is
  // repainted and comes off quietly: without setting off the page's own color fades.)
  function showVeil() {
    if (veil) return;
    if (!scopes.isRunning()) scopes.start();
    scopes.quietly(() => {
      veil = scopes.createSheet(veilCss());
      veilKey = theme.key;
      scopes.apply(document);
    });
    veilTimer = setTimeout(hideVeil, 3000);
  }
  // The veil may go up before the settings are in; repaint it once they are.
  function tintVeil() {
    if (veil && veilKey !== theme.key) {
      scopes.quietly(() => veil.replaceSync(veilCss()));
      veilKey = theme.key;
    }
  }
  function hideVeil() {
    if (!veil) return;
    clearTimeout(veilTimer);
    scopes.quietly(() => {
      veil = null;
      scopes.apply(document);
    });
    idle();
  }

  // The veil comes off once the page's stylesheets are in and converted - not before: a slow
  // stylesheet (worse, one we must fetch a copy of) would otherwise get a moment of white.
  // Asked again at every milestone; the timer in showVeil is the backstop.
  function liftVeil() {
    if (!veil || document.readyState === 'loading' || linksPending()) return;
    setTimeout(() => {
      if (veil && !linksPending()) engine.whenSettled(() => !linksPending() && hideVeil());
    }, 0); // after the engine has seen the same event and queued its work
  }

  // ---- on / off ------------------------------------------------------------------------------

  function idle() {
    if (!active && !veil && !D.images.isActive() && scopes.isRunning()) scopes.stop();
  }

  // Images are handled whenever the page ends up dark - by our doing or its own.
  function syncImages(pageChanged) {
    const on = settings.images && mode !== 'off' && kind !== 'filter' && (active || verdict === 'dark');
    if (on && !scopes.isRunning()) scopes.start();
    D.images.configure(on, settings.imageStrength, settings.text, settings.surface);
    if (on && pageChanged) D.images.reset();
    idle();
  }

  // ---- PDFs -------------------------------------------------------------------------------------
  // Chrome shows a PDF through a plugin no extension can style from inside, so all there is to
  // work with is the outside: invert the whole view (paper dark, ink light), then take the
  // edge off the viewer's own toolbar, which comes out light.
  const isPdf = document.contentType === 'application/pdf';
  let pdfSheet = null;
  scopes.addProvider((scope) => (kind === 'pdf' && scope === document ? [pdfSheet] : null));

  function syncPdf() {
    const on = mode !== 'off' && settings.pdf;
    if (on === active) return;
    active = on;
    kind = on ? 'pdf' : null;
    if (on) {
      pdfSheet ||= scopes.createSheet(`:root{filter:${D.filtermode.FLIP} brightness(0.85) !important}`);
      if (!scopes.isRunning()) scopes.start();
      else scopes.apply(document);
    } else {
      scopes.apply(document);
      idle();
    }
  }

  // Simple invert is a per-site choice, on by default for a few sites drawn on canvas.
  const wantsFilter = () => site.filter ?? S.FILTER_BY_DEFAULT.includes(topHost);

  function activate() {
    const want = wantsFilter() ? 'filter' : 'dynamic';
    if (active && kind !== want) deactivate();
    if (active) {
      if (kind === 'dynamic') {
        engine.setTheme(theme);
        D.inline.start(theme);
      }
      return;
    }
    active = true;
    kind = want;
    if (!scopes.isRunning()) scopes.start();
    if (kind === 'filter') {
      hideVeil(); // the veil is dark; inverted it would be a white flash
      D.filtermode.start();
    } else {
      // (all at once, and without setting off the color fades the page has declared)
      scopes.quietly(() => {
        if (document.readyState === 'loading') showVeil();
        engine.start(theme);
        D.inline.start(theme);
      });
      liftVeil();
    }
    syncImages(true);
    report();
  }

  function deactivate() {
    if (!active) return;
    active = false;
    if (kind === 'filter') D.filtermode.stop();
    else {
      scopes.quietly(() => {
        engine.stop();
        D.inline.stop();
      });
    }
    kind = null;
    hideVeil();
    syncImages(true);
    report();
  }

  // ---- judging the page ----------------------------------------------------------------------

  // Stylesheets still on their way would make any page look white for a moment.
  function cssPending() {
    if (loaded) return false;
    return linksPending();
  }
  function linksPending() {
    for (const l of document.querySelectorAll('link[rel~="stylesheet" i]')) {
      if (!l.sheet && !l.disabled && l.href && !l.media.match(/^\s*print\s*$/i)) return true;
    }
    return false;
  }

  // Looking at the page "as the site styled it" costs next to nothing while none of our sheets
  // are on. While they are, it means switching them off and on again, and the browser restyles
  // the whole page each time - a hitch you can feel on a heavy page. So with our sheets on, a
  // look needs a reason:
  //   - it was asked for (`force`: load milestones, a settings change),
  //   - the site visibly switched themes (`expected`), or changed something else on <html> or
  //     <body>, which is where themes get switched,
  //   - the page changed, and either what made it look light last time is gone, or we never
  //     knew what that was, or it is still settling after a load or a navigation,
  //   - or it has simply been a long time.
  // Reasons that keep coming back with the same answer are heard less and less often.
  const MIN_GAP = 1200;
  const MAX_GAP = 60000;
  const HEARTBEAT = 300000;
  const SETTLING = 12000;
  const MAX_FLIPS = 6;
  const CALM_AFTER = 60000;

  function evidenceGone() {
    if (!evidence.length) return false;
    let gone = 0;
    for (const ref of evidence) {
      const el = ref.deref();
      if (!el || !el.isConnected || !el.checkVisibility()) gone++;
    }
    return gone * 2 >= evidence.length;
  }
  function reason(now) {
    if (expected || rootChanged || now - lastLook > HEARTBEAT) return true;
    if (!changed) return false;
    return !evidence.length || now - stirred < SETTLING || evidenceGone();
  }
  // A page we are darkening is only let go when it is thoroughly dark (`sticky`): one with
  // light parts worth mentioning would flip back and forth as the reader scrolls past them.
  // That is about scrolling. When the site itself has just switched themes, or the page has
  // only now finished loading (a look that was asked for), it is judged afresh, by the
  // ordinary bar - or a site that turns itself dark a moment after it first showed light
  // would be held on to for good.
  const look = (force) => detect.sample(false, active && force !== true && !expected);
  const FADES = /color|background|fill|stroke|shadow|border|outline|decoration/i;
  let fadeWaits = 0;
  function fading() {
    try {
      for (const a of document.getAnimations()) {
        if (a.transitionProperty && a.playState === 'running' && FADES.test(a.transitionProperty)) return true;
      }
    } catch {
      /* no animations to ask about */
    }
    return false;
  }

  function judge(force) {
    clearTimeout(judgeTimer);
    judgePending = false;
    if (isPdf || mode !== 'auto' || !document.body) return;
    const now = performance.now();
    if (flips > MAX_FLIPS) {
      // wavering: the page stays darkened (see conclude) until it has been quiet for a while
      if (now - lastFlip < CALM_AFTER) return;
      flips = 0;
    }
    if (cssPending()) return;
    const ours = active || veil;
    // A color fade of the page's own that is under way would be cut short by switching our
    // sheets off and on (its end value changes under it). Let it finish first.
    if (ours && fadeWaits < 12 && fading()) {
      fadeWaits++;
      return judgeSoon(400, force);
    }
    fadeWaits = 0;
    if (force !== true) {
      if (ours) {
        if (!reason(now)) return;
        const wait = (expected ? hintGap : gap) - (now - lastLook);
        if (wait > 0) return judgeSoon(wait + 20);
      } else if (now - lastLook < 150) {
        return;
      }
    }
    lastLook = now;
    changed = false;
    rootChanged = false;
    const seen = ours ? scopes.withoutUs(() => look(force)) : look(force);
    looks++;
    lookMs += performance.now() - now; // with our sheets on, the last restyle this causes comes later and is not in here
    if (seen === 'bare') {
      // A frame with no background of its own shows its host page: do what the host is doing.
      // (Forcing dark colors on it while the host is not ours would make Chrome back the frame
      // with an opaque box.)
      D.bridge.top().then((top) => {
        if (mode === 'auto') conclude(top && top.active ? 'light' : 'dark', force, true);
      });
      return;
    }
    conclude(seen, force, false);
  }

  // `borrowed`: the answer came from the host page, it says nothing lasting about this site.
  function conclude(seen, force, borrowed) {
    // A hint that the site switched themes gets a prompt look - but a page that keeps hinting
    // while nothing changes is believed less and less.
    if (expected) hintGap = verdict && verdict !== seen ? MIN_GAP : Math.min(hintGap * 2, 30000);
    if (verdict && verdict !== seen) {
      // A change right after the site visibly switched themes is the site's doing, as often as
      // the user likes. Changes out of nowhere (popups, slideshows, the detector wavering) are
      // counted, and forgotten again when they stop coming.
      const now = performance.now();
      if (now - lastFlip > CALM_AFTER) flips = 0;
      if (!expected) {
        flips++;
        lastFlip = now;
      }
      gap = MIN_GAP;
      calm = 3000;
    } else if (force !== true) {
      gap = Math.min(gap * 2, MAX_GAP);
      calm = Math.min(calm * 2, 12000);
    }
    expected = false;
    // A page that cannot make up its mind gets darkened: on its dark screens that changes
    // little, on its light ones a lot.
    if (flips > MAX_FLIPS) seen = 'light';
    verdict = seen;
    if (seen === 'light') {
      evidence = (!borrowed && detect.last()?.evidence) || [];
      activate();
    } else {
      evidence = [];
      deactivate();
      hideVeil();
    }
    syncImages(false);
    if (!borrowed) remember();
    report();
  }

  function judgeSoon(delay = 350, force = false) {
    clearTimeout(judgeTimer);
    judgePending = true;
    judgeTimer = setTimeout(() => judge(force), delay);
  }

  // A load milestone: worth a look whatever the cost - once. With our sheets on, the page is
  // looked at when it has been parsed; when it has finished loading (`final`) only if it
  // changed in between, which judge() works out for itself.
  function milestone(final) {
    stirred = performance.now();
    const costly = active || veil;
    if (costly && final && verdict && lastLook > -1e8) return judge();
    const since = stirred - lastLook;
    if (costly && since < 500) judgeSoon(520 - since, true);
    else judge(true);
  }

  // Sites have many ways of switching themes that leave no trace we watch for: a class on a
  // wrapper, a rule added to a stylesheet, a stylesheet switched on. What they share is that
  // somebody asked for it - a click, a key - and that the page changes color wholesale. So
  // when the reader starts to do something, what the things that made the page look light
  // look like (through our sheets) is noted, and compared a moment later. Most of them
  // changing at once is as good as an announcement.
  let noted = null; // { at, tones: [[ref, text]] }
  const toneOf = (el) => {
    const cs = getComputedStyle(el);
    return `${cs.backgroundColor} ${cs.color}`;
  };
  const typing = (el) => !!el && el.nodeType === 1 && (el.isContentEditable || /^(?:input|textarea|select)$/.test(el.localName));
  function noteTones(ev) {
    if (!active || kind !== 'dynamic' || mode !== 'auto' || !evidence.length) return;
    if (ev.type === 'keydown' && typing(ev.target)) return;
    const now = performance.now();
    if (noted && now - noted.at < 400) return;
    const tones = [];
    for (const ref of evidence) {
      const el = ref.deref();
      if (el && el.isConnected) tones.push([ref, toneOf(el)]);
    }
    noted = { at: now, tones };
  }
  function recolored() {
    if (!noted || !active || performance.now() - noted.at > 4000) return false;
    let same = 0;
    let other = 0;
    for (const [ref, was] of noted.tones) {
      const el = ref.deref();
      if (!el || !el.isConnected) continue;
      if (toneOf(el) === was) same++;
      else other++;
    }
    if (other <= same) return false;
    noted = null; // (said once)
    return true;
  }

  // Something happened that often comes with a change of scenery (a click, a key, a scroll,
  // a navigation inside an app): look again shortly, and once more when things have landed.
  // judge() decides for itself whether a look is worth its price.
  let pokedAt = -1e9;
  function poke() {
    calm = 3000;
    const now = performance.now();
    if (mode !== 'auto' || now - pokedAt < 400) return;
    pokedAt = now;
    const again = () => {
      if (recolored()) expected = true;
      judge();
    };
    setTimeout(again, 300);
    setTimeout(again, 1300);
  }

  function remember() {
    if (!verdict || !loaded || !VERDICT_KEY || (cached && cached.v === verdict)) return;
    cached = { v: verdict, t: Date.now() };
    try {
      chrome.storage.local.set({ [VERDICT_KEY]: cached }).catch(() => {});
    } catch {
      /* extension reloaded */
    }
    try {
      localStorage.setItem(HINT_KEY, verdict === 'light' ? 'l' : 'd');
    } catch {
      /* storage blocked here */
    }
  }

  // ---- settings -> mode ------------------------------------------------------------------------

  function configure() {
    theme = color.makeTheme({ surface: settings.surface, text: settings.text });
    tintVeil();
    let next = 'auto';
    why = null;
    if (!settings.enabled) [next, why] = ['off', 'disabled'];
    else if (site.mode === 'off') [next, why] = ['off', 'site'];
    else if (settings.followSystem && !matchMedia('(prefers-color-scheme: dark)').matches) [next, why] = ['off', 'system'];
    else if (site.mode === 'on') next = 'on';
    mode = next;
    if (isPdf) {
      hideVeil();
      syncPdf();
      return report();
    }
    if (mode === 'off') {
      deactivate();
      hideVeil();
      verdict = null;
      if (why !== 'system') {
        // switched off for good: the next visit must not start with a dark backdrop
        try {
          localStorage.removeItem(HINT_KEY);
        } catch {
          /* storage blocked here */
        }
      }
    } else if (mode === 'on') {
      activate();
    } else if (active) {
      activate(); // already running: pick up a changed theme or engine choice
      judge(true);
    } else if (verdict === 'light' || (!verdict && cached && cached.v === 'light')) {
      activate(); // seen light before: start dark right away, the checks below still run
      // (while the page is still arriving, the first look worth its price is the one at
      // DOMContentLoaded - see milestone)
      if (document.readyState !== 'loading') judge(true);
    } else {
      hideVeil();
      judge(true);
    }
    syncImages(false);
    report();
  }

  function report() {
    if (!isTop) return;
    const state = { host: topHost, mode, why, active, verdict };
    const key = JSON.stringify(state);
    if (key === lastReport) return;
    lastReport = key;
    D.bridge.status(state);
  }
  // the latest look in a form that can be sent in a message
  const lookInfo = (extra) => {
    const last = detect.last() || {};
    return { ...last, evidence: last.evidence ? last.evidence.length : 0, n: looks, total: Math.round(lookMs), flips, gap, ...extra };
  };
  const currentState = () => ({ host: topHost, mode, why, active, verdict, engine: kind, stats: kind === 'dynamic' ? engine.stats() : null, look: lookInfo() });

  // ---- wiring ------------------------------------------------------------------------------------

  // The quickest possible hint, before settings arrive: did this origin need us last time?
  try {
    if (localStorage.getItem(HINT_KEY) === 'l') showVeil();
  } catch {
    /* storage blocked here */
  }

  const keys = [S.SETTINGS_KEY, SITE_KEY];
  if (VERDICT_KEY) keys.push(VERDICT_KEY);
  chrome.storage.local.get(keys).then((got) => {
    settings = S.merge(got[S.SETTINGS_KEY]);
    site = got[SITE_KEY] || {};
    cached = (VERDICT_KEY && got[VERDICT_KEY]) || null;
    configure();
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let touched = false;
    if (changes[S.SETTINGS_KEY]) {
      settings = S.merge(changes[S.SETTINGS_KEY].newValue);
      touched = true;
    }
    if (changes[SITE_KEY]) {
      site = changes[SITE_KEY].newValue || {};
      touched = true;
    }
    if (touched) configure();
  });

  // Moments worth a look: the body appearing, stylesheets arriving, the page finishing, and
  // anything that smells like a theme switch (attributes changing on <html> or <body>).
  // A theme switch nearly always shows up as a class or attribute on <html> or <body> with a
  // telling name. Anything else changing there (modal-open, scroll states...) is probably
  // noise: still worth a look, but only once in a long while.
  const THEMEISH = /dark|light|night|theme|mode|scheme|black|dim|contrast|invert/i;
  const themeWatch = new MutationObserver((records) => {
    let likely = false;
    for (const r of records) {
      const name = r.attributeName || '';
      const now = r.target.getAttribute(name) || '';
      const was = r.oldValue || '';
      if (name === 'class') {
        const a = new Set(was.split(/\s+/));
        const b = new Set(now.split(/\s+/));
        for (const t of b) if (!a.has(t) && THEMEISH.test(t)) likely = true;
        for (const t of a) if (!b.has(t) && THEMEISH.test(t)) likely = true;
      } else if (name === 'style') {
        likely ||= /background|color/i.test(was + now);
      } else {
        likely ||= THEMEISH.test(name) || THEMEISH.test(was) || THEMEISH.test(now);
      }
    }
    detect.forget(); // (whatever changed up here may have changed the colors of everything)
    if (likely) {
      if (performance.now() - lastHint > 60000) hintGap = 1200;
      lastHint = performance.now();
      expected = true;
      // (a look already on its way stays on its way: re-arming it on every change would let a
      // page that keeps changing put it off forever)
      if (!judgePending) judgeSoon();
    } else {
      rootChanged = true;
      if (!judgePending) judgeSoon(Math.max(1000, 10000 - (performance.now() - lastLook)));
    }
  });
  const watchTheme = () => {
    themeWatch.observe(document.documentElement, { attributes: true, attributeOldValue: true });
    themeWatch.observe(document.body, { attributes: true, attributeOldValue: true });
  };
  const early = new MutationObserver(() => {
    if (!document.body) return;
    early.disconnect();
    watchTheme();
    if (!(active || veil)) judge(true); // (free while nothing of ours is on the page; otherwise wait for the parsed page)
  });
  if (document.body) watchTheme();
  else early.observe(document, { childList: true, subtree: true });
  document.addEventListener('load', (ev) => {
    if (!ev.target || ev.target.nodeName !== 'LINK') return;
    if (!loaded && !verdict) judge(true);
    liftVeil();
  }, true);
  document.addEventListener('error', (ev) => {
    if (ev.target && ev.target.nodeName === 'LINK') liftVeil();
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    milestone(false);
    liftVeil();
  }, { once: true });
  const onLoad = () => {
    loaded = true;
    milestone(true);
    remember(); // (what was seen while loading counts from here on, look or no look)
    liftVeil();
    setTimeout(() => judge(!verdict), 2000); // apps that paint after load
  };
  if (loaded) onLoad();
  else window.addEventListener('load', onLoad, { once: true });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => configure());
  // Pages change under us without announcing it: a popup's backdrop goes away, an app paints
  // its real face after a splash, a slideshow moves on. So keep looking - often while nothing
  // of ours is on the page (it costs next to nothing then, and less often still while the
  // answer stays the same), and only for a reason while something is (see judge).
  scopes.onMutations(() => {
    changed = true;
    detect.touched();
  });
  setInterval(() => {
    if (document.visibilityState !== 'visible' || mode !== 'auto' || judgePending) return;
    if (active || veil || performance.now() - lastLook >= calm - 500) judge();
  }, 3000);
  // What the reader does is the best hint that the scenery is about to change.
  let scrollTimer = 0;
  addEventListener('scroll', () => {
    if (mode !== 'auto' || scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = 0;
      calm = 3000;
      judge();
    }, 500);
  }, { capture: true, passive: true });
  addEventListener('pointerdown', noteTones, { capture: true, passive: true });
  addEventListener('keydown', noteTones, { capture: true, passive: true });
  addEventListener('pointerup', poke, { capture: true, passive: true });
  addEventListener('keyup', poke, { capture: true, passive: true });
  // Going somewhere else inside an app (same document, new address) is as good as a page load.
  let lastPath = location.pathname;
  const navigated = () => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      detect.forget();
      stirred = performance.now();
      gap = MIN_GAP;
      changed = true;
    }
    pokedAt = -1e9;
    poke();
  };
  addEventListener('popstate', navigated);
  addEventListener('hashchange', navigated);
  try {
    window.navigation?.addEventListener('currententrychange', navigated);
  } catch {
    /* no Navigation API here */
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !isTop) return false;
    if (msg.type === 'dimsum:state') sendResponse(currentState());
    else if (msg.type === 'dimsum:builds') sendResponse(engine.builds()); // per-stylesheet timings, for debugging
    else if (msg.type === 'dimsum:var') sendResponse({ name: msg.name, type: engine.varType(msg.name), shape: engine.varShape(msg.name) }); // what a custom property is taken to hold, for debugging
    else if (msg.type === 'dimsum:look') {
      // a fresh, complete look at the page as the site styled it, for debugging the detector
      const began = performance.now();
      scopes.withoutUs(() => detect.sample(true));
      sendResponse(lookInfo({ took: Math.round((performance.now() - began) * 10) / 10 }));
    }
    return false;
  });
})();
