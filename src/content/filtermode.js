// Simple invert: the fallback for pages the color engine cannot reach, such as documents
// drawn on a <canvas>. The whole page is inverted (hue kept), then photos, video and embeds
// are inverted back. Blunt, but it works on anything.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { scopes } = D;

  // invert(0.9) maps white to a soft #1a1a1a instead of pure black. Undoing it on media is
  // "rotate hue back, invert fully, then contrast(1.25)": 1.25 * (1 - y) - 0.125 = x.
  const FLIP = 'invert(0.9) hue-rotate(180deg)';
  const UNFLIP = 'hue-rotate(180deg) invert(1) contrast(1.25)';
  const CSS_TEXT = `:where(:root){background-color:#fff}:root{filter:${FLIP} !important}img,video,iframe,embed,object,svg image{filter:${UNFLIP} !important}`;

  let active = false;
  let sheet = null;

  scopes.addProvider(() => (active ? [sheet] : null));

  D.filtermode = {
    FLIP,
    start() {
      if (active) return;
      active = true;
      sheet ||= scopes.createSheet(CSS_TEXT);
      scopes.applyAll();
    },
    stop() {
      if (!active) return;
      active = false;
      scopes.applyAll();
    },
    isActive: () => active,
  };
})();
