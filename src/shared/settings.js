// Settings shape and storage keys, shared by the page scripts, the worker and the popup.
(() => {
  const D = (globalThis.Dimsum ||= {});

  const DEFAULTS = Object.freeze({
    enabled: true, // master switch
    followSystem: false, // only run while the OS / browser is in dark mode
    surface: 0.205, // how dark white backgrounds become (OKLCH lightness)
    text: 0.93, // how bright black text becomes
    images: true, // soften glaring images
    imageStrength: 0.28, // how much a fully white image is dimmed
    pdf: true, // darken PDFs
  });

  D.settings = {
    DEFAULTS,
    // sites whose content is painted on a canvas: these start out with simple invert
    FILTER_BY_DEFAULT: Object.freeze(['docs.google.com']),
    SETTINGS_KEY: 'settings',
    merge: (stored) => ({ ...DEFAULTS, ...(stored || {}) }),
    // per-site choice, keyed by the top-level site: { mode: 'auto' | 'on' | 'off', filter: bool }
    siteKey: (host) => `s:${host}`,
    // what we last saw a host look like on its own: { v: 'dark' | 'light', t: epoch ms }
    verdictKey: (host) => `v:${host}`,
  };
})();
