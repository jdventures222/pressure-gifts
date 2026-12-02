#!/usr/bin/env node
// Measures every tap target on a served build in headless Chrome: each visible link, button, input and tab must be
// at least 44 px in its smaller dimension, and taps near each edge of it must land on it (not on a neighbor).
// Pages: every .html file under --dist, plus finder steps and a search, at 360, 390, 768 and 1440 px wide.
// Usage: node tools/tap-targets.mjs --dist dist --base http://127.0.0.1:8080 [--chrome <path>] [--max 50]
// Serve the build yourself first (any static server on 127.0.0.1). Exits 1 when a target fails. No dependencies:
// it talks to Chrome over --remote-debugging-pipe.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

export const WIDTHS = [360, 390, 768, 1440];
const MIN = 44;

// Starts headless Chrome on a fresh profile and returns { send, close }. send(method, params, sessionId) -> result.
export async function openChrome(chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tap-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--use-mock-keychain', '--password-store=basic', '--hide-scrollbars',
    `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  let buf = Buffer.alloc(0);
  proc.stdio[4].on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (let i; (i = buf.indexOf(0)) >= 0; buf = buf.subarray(i + 1)) {
      const msg = JSON.parse(buf.subarray(0, i).toString('utf8'));
      const p = msg.id && pending.get(msg.id);
      if (p) { pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result); }
      else for (const f of listeners) f(msg);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    proc.stdio[3].write(`${JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
  const once = (method, sessionId, ms = 15000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { listeners.delete(f); reject(new Error(`timed out waiting for ${method}`)); }, ms);
    const f = (msg) => { if (msg.method === method && msg.sessionId === sessionId) { clearTimeout(t); listeners.delete(f); resolve(msg.params); } };
    listeners.add(f);
  });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const close = async () => { proc.kill(); await exited; fs.rmSync(profile, { recursive: true, force: true }); };
  return { send, once, close, pid: proc.pid };
}

// Opens a page target and returns helpers to size the viewport, load a URL and run an expression in it.
export async function openPage(c) {
  const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  await c.send('Page.enable', {}, sessionId);
  const evaluate = async (expression) => (await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  return {
    sessionId,
    evaluate,
    size: (width, height = 900) => c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 }, sessionId),
    async load(url) {
      const loaded = c.once('Page.loadEventFired', sessionId);
      await c.send('Page.navigate', { url }, sessionId);
      await loaded;
      // Fonts in, and the finder or search drawn if the page has one.
      await evaluate(`(async () => { await document.fonts.ready; for (let i = 0; i < 40; i++) {
        const f = document.getElementById('finder'); const q = document.getElementById('q'); const r = document.getElementById('results');
        const busy = (f && f.querySelector('.status')) || (q && q.value.trim().length >= 3 && r && !r.children.length);
        if (!busy) break; await new Promise((res) => setTimeout(res, 50)); }
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))); })()`);
    },
  };
}

// Runs in the page: every visible interactive element, scrolled into view, measured and hit-tested.
const MEASURE = `(() => {
  const out = []; let n = 0;
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab], [role=button], [tabindex]:not([tabindex="-1"])';
  for (const el of document.querySelectorAll(sel)) {
    if (el.closest('[hidden], .sprite') || el.classList.contains('skip')) continue; // the skip link shows only on focus
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (!el.getClientRects().length) continue;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); // the site scrolls smoothly
    const r = el.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1) continue; // visually hidden (.vh)
    n++;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pts = [[cx, cy], [cx, r.top + 2], [cx, r.bottom - 2], [r.left + 2, cy], [r.right - 2, cy]];
    const names = ['center', 'top', 'bottom', 'left', 'right'];
    const lost = pts.map(([x, y], i) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return names[i] + ' off screen';
      const h = document.elementFromPoint(x, y);
      return !h || !(h === el || el.contains(h)) ? names[i] + ' hits ' + (h ? h.tagName.toLowerCase() + (typeof h.className === 'string' && h.className ? '.' + h.className.split(' ')[0] : '') : 'nothing') : '';
    }).filter(Boolean);
    const miss = lost.length;
    if (Math.min(r.width, r.height) < ${MIN} || miss) {
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/)[0] : '';
      const where = el.parentElement ? (el.parentElement.closest('[class]')?.className.split(' ')[0] || '') : '';
      out.push({ what: el.tagName.toLowerCase() + (cls ? '.' + cls : '') + ' in .' + where, text: (el.textContent || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 30),
        w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, miss, lost: lost.join(', ') });
    }
  }
  return { n, out };
})()`;

async function main() {
  const { values } = parseArgs({ options: { dist: { type: 'string', default: 'dist' }, base: { type: 'string' }, chrome: { type: 'string' }, max: { type: 'string', default: '60' } } });
  if (!values.base) { console.error('Usage: node tools/tap-targets.mjs --dist dist --base http://127.0.0.1:8080 [--chrome <path>]'); process.exit(2); }
  const base = values.base.replace(/\/$/, '');
  const pages = fs.readdirSync(values.dist, { recursive: true }).filter((f) => f.endsWith('.html')).sort()
    .map((f) => `/${f.replace(/index\.html$/, '')}`);
  pages.push('/finder/?for=toys', '/finder/?for=toys&budget=25&like=age-5', '/finder/?for=coworker&budget=20&like=any', '/search/?q=lego');
  const c = await openChrome(values.chrome);
  let checked = 0;
  const fails = new Map(); // what + text + width -> { pages, sample }
  try {
    const p = await openPage(c);
    for (const width of WIDTHS) {
      await p.size(width);
      for (const page of pages) {
        await p.load(base + page);
        const { n, out } = await p.evaluate(MEASURE);
        checked += n;
        for (const f of out) {
          const key = `${width} ${f.what} "${f.text}"`;
          if (!fails.has(key)) fails.set(key, { pages: [], f });
          fails.get(key).pages.push(page);
        }
      }
    }
  } finally {
    await c.close();
  }
  console.log(`Checked ${checked} tap targets on ${pages.length} pages at ${WIDTHS.join(', ')} px.`);
  const list = [...fails].slice(0, Number(values.max));
  for (const [key, { pages: on, f }] of list) {
    console.log(`FAIL ${key}: ${f.w} x ${f.h} px, ${f.miss} of 5 edge taps land elsewhere${f.miss ? ` (${f.lost})` : ''}; ${on.length} page(s), first ${on[0]}`);
  }
  if (fails.size > list.length) console.log(`... and ${fails.size - list.length} more`);
  console.log(fails.size ? `${fails.size} failing target kinds.` : `All tap targets are at least ${MIN} px and take their own taps.`);
  process.exit(fails.size ? 1 : 0);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) main();
