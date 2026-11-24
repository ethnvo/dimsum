// Messages to the background worker. Everything fails soft: if the worker is gone
// (extension reloaded) callers just get null.
(() => {
  const D = (globalThis.Dimsum ||= {});

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  D.bridge = {
    // text of a stylesheet this page cannot read itself (another origin), or null
    fetchCss: (url) => send({ type: 'dimsum:css', url }).then((r) => (r && r.ok ? r.text : null)),
    // pixel statistics for an image this page cannot read itself, or null
    analyze: (url) => send({ type: 'dimsum:image', url }).then((r) => (r && r.ok ? r : null)),
    // a light copy (data: url) of a dark glyph image this page cannot read itself, or null
    flip: (url, theme) => send({ type: 'dimsum:flip', url, surface: theme.bg.pole, text: theme.fg.hi }).then((r) => (r && r.ok ? r.data : null)),
    // what the top page of this tab is doing (asked by frames), or null
    top: () => send({ type: 'dimsum:top' }),
    // tell the worker what this tab is doing (drives the toolbar icon)
    status: (state) => send({ type: 'dimsum:status', state }),
  };
})();
