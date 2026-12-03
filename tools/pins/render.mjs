// Renders every pages/*.html in a work folder to a 1000x1500 PNG in headless Chrome over CDP, from a 127.0.0.1 server.
// Checks per pin: both web fonts loaded, nothing drawn past the 1000x1500 frame or the 48 px bottom margin.
// Usage: node render.mjs <work> <out-dir>   (removes its Chrome profile when done)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const [work, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
fs.mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = path.join(work, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const ok = p.startsWith(work + path.sep) && fs.existsSync(p) && fs.statSync(p).isFile();
  res.writeHead(ok ? 200 : 404, { 'content-type': types[path.extname(p)] || 'text/plain' });
  res.end(ok ? fs.readFileSync(p) : 'not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank']);
console.log(`chrome pid ${chrome.pid}`);
const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
  setTimeout(() => reject(new Error('chrome did not start: ' + buf.slice(0, 300))), 20000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
const s = (method, params) => send(method, params, sid);
await s('Page.enable');
await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1500, deviceScaleFactor: 1, mobile: false });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = async (expr) => {
  const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ': ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
};

let fails = 0;
for (const file of fs.readdirSync(path.join(work, 'pages')).filter((f) => f.endsWith('.html')).sort()) {
  const name = file.replace(/\.html$/, '');
  await s('Page.navigate', { url: `${base}/pages/${file}` });
  for (let i = 0; i < 50; i++) { await sleep(100); if (await ev('document.readyState') === 'complete') break; }
  const fonts = await ev(`(async () => { await document.fonts.ready;
    const a = await document.fonts.load('800 96px "Bricolage Grotesque"'); const b = await document.fonts.load('700 40px "Manrope"');
    return a.length > 0 && b.length > 0 && [...document.fonts].every((f) => f.status === 'loaded'); })()`);
  await sleep(200);
  const over = await ev(`[...document.querySelectorAll('.pin *')].filter((e) => { const r = e.getBoundingClientRect();
    return r.width && (r.right > 1000.5 || r.bottom > 1452.5 || r.left < -.5); }).map((e) => e.className.baseVal ?? e.className).slice(0, 5)`);
  const foot = await ev(`Math.round(document.querySelector('.foot').getBoundingClientRect().top - [...document.querySelectorAll('.foot ~ *, .pin > :not(.foot)')].reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom), 0))`);
  const { data } = await s('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1000, height: 1500, scale: 1 } });
  fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(data, 'base64'));
  const ok = fonts && over.length === 0 && foot >= 32;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: fonts ${fonts ? 'loaded' : 'MISSING'}, overflow ${over.length ? over.join(',') : 'none'}, gap above footer ${foot}px`);
}
await new Promise((r) => { chrome.once('exit', r); chrome.kill(); });
fs.rmSync(profile, { recursive: true, force: true });
server.close();
process.exit(fails ? 1 : 0);
