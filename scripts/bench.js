// Compares main-thread cost of a heavy synthetic page with and without the extension.
//   node scripts/bench.js [runs=3]
import { serve, launch } from '../test/e2e/harness.js';

const runs = Number(process.argv[2] || 3);
const median = (xs) => xs.slice().sort((a, b) => a - b)[xs.length >> 1];
const server = await serve();
const results = {};
try {
  for (const extension of [false, true]) {
    const rows = [];
    for (let i = 0; i < runs; i++) {
      const browser = await launch({ extension });
      try {
        const page = await browser.ctx.newPage();
        const cdp = await browser.ctx.newCDPSession(page);
        await cdp.send('Performance.enable');
        const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value * 1000]));
        await page.goto(server.url(`bench${i}`, 'bench.html'), { waitUntil: 'load' });
        await page.waitForTimeout(2500);
        const a = await read();
        await page.waitForTimeout(6000);
        const b = await read();
        let engine = null;
        if (extension) {
          const sw = await browser.worker();
          engine = await sw.evaluate(async () => {
            const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').includes('bench.html'));
            return (await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 })).stats;
          });
        }
        rows.push({ task: a.TaskDuration, script: a.ScriptDuration, style: a.RecalcStyleDuration, layout: a.LayoutDuration, idleTask: b.TaskDuration - a.TaskDuration, idleStyle: b.RecalcStyleDuration - a.RecalcStyleDuration, idleScript: b.ScriptDuration - a.ScriptDuration, engine: engine ? engine.ms : 0 });
      } finally {
        await browser.close();
      }
    }
    results[extension ? 'dimsum' : 'plain'] = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, Math.round(median(rows.map((r) => r[k])))]));
  }
} finally {
  await server.close();
}
console.log('median ms over', runs, 'runs (load = first 2.5s, idle = next 6s)');
console.table(results);
