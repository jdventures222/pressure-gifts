// Product photos: the Creators API fetcher on a fake API and clock (no network), and build.mjs --images on the
// fixture catalog: photos only from a fresh file, only on the cards it covers, and nowhere else.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fetchImages, writeAtomic, outsideRepo } from '../tools/creators-images.mjs';
import { build, auditFiles, loadCatalog } from '../build.mjs';
import { PHOTO_LINES_RE, HOSTED_LINES_RE, PHOTO_SIZES } from '../src/render.mjs';
import { ROOT, FIXTURES, CONFIG_PATH, tmpDir, walk, buildFixtures } from './helpers.mjs';

const dir = tmpDir();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const TAG = config.tags.default;

// The fetcher
const TOKEN_URL = 'https://api.amazon.com/auth/o2/token';
const ITEMS_URL = 'https://creatorsapi.amazon/catalog/v1/getItems';
const SECRET = 'cs-SECRET-9f8e7d6c';
const TOKEN = 'Atza|TOKEN-1a2b3c4d';
const asinsN = (n) => Array.from({ length: n }, (_, i) => `B0IMG${String(i).padStart(5, '0')}`);
const amz = (id) => `https://m.media-amazon.com/images/I/${id}.jpg`;
const sized = (asin, m = {}, l = {}) => ({ medium: { url: amz(`${asin}m._SL160_`), width: 160, height: 160, ...m }, large: { url: amz(`${asin}L._SL500_`), width: 500, height: 500, ...l } });
const item = (asin, m, l) => ({ asin, images: { primary: sized(asin, m, l) } });
const ok = (items) => ({ status: 200, json: { itemsResult: { items } } });

// A fake Creators API on a fake clock: each call and each sleep is a mark with the time it happened; a call takes
// 100 ms. reply(body, n) answers the nth getItems call; a reply with text instead of json is not JSON.
function fakeApi({ reply = (body) => ok(body.itemIds.map((a) => item(a))), token = () => ({ status: 200, json: { access_token: TOKEN, token_type: 'bearer', expires_in: 3600 } }), fail = null } = {}) {
  let t = 1_000_000;
  const marks = [];
  const lines = [];
  let n = 0;
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    marks.push({ kind: url === TOKEN_URL ? 'token' : url === ITEMS_URL ? 'items' : `other ${url}`, at: t, headers: init.headers, body, method: init.method });
    t += 100;
    if (fail) throw fail;
    const r = url === TOKEN_URL ? token(body) : reply(body, n++);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => (r.text !== undefined ? JSON.parse(r.text) : r.json) };
  };
  const sleep = async (ms) => { marks.push({ kind: 'sleep', at: t, ms }); t += ms; };
  return { fetch, now: () => t, sleep, marks, lines, log: (line) => lines.push(line) };
}
const run = (api, asins) => fetchImages({ asins, clientId: 'client-id', clientSecret: SECRET, partnerTag: TAG, fetch: api.fetch, now: api.now, sleep: api.sleep, log: api.log });

test('fetcher: one token, batches of 10, one getItems a second, and Amazon\'s request shape', async () => {
  const api = fakeApi();
  const { file, dropped } = await run(api, asinsN(25));
  assert.deepEqual(api.marks.map((m) => m.kind), ['token', 'items', 'sleep', 'items', 'sleep', 'items']);
  const [tok] = api.marks;
  assert.equal(tok.method, 'POST');
  assert.equal(tok.headers['Content-Type'], 'application/json');
  assert.deepEqual(tok.body, { grant_type: 'client_credentials', client_id: 'client-id', client_secret: SECRET, scope: 'creatorsapi::default' });
  const calls = api.marks.filter((m) => m.kind === 'items');
  assert.deepEqual(calls.map((c) => c.body.itemIds.length), [10, 10, 5]);
  assert.deepEqual(calls.flatMap((c) => c.body.itemIds), asinsN(25));
  for (const c of calls) {
    assert.deepEqual({ ...c.body, itemIds: [] }, { itemIds: [], itemIdType: 'ASIN', marketplace: 'www.amazon.com', partnerTag: TAG, resources: ['images.primary.medium', 'images.primary.large'] });
    assert.deepEqual(c.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, 'x-marketplace': 'www.amazon.com' });
  }
  for (let i = 1; i < calls.length; i++) assert.ok(calls[i].at - calls[i - 1].at >= 1000, `call ${i + 1} came ${calls[i].at - calls[i - 1].at} ms after the last`);
  assert.deepEqual(api.marks.filter((m) => m.kind === 'sleep').map((m) => m.ms), [900, 900]);
  assert.equal(file.fetched_at, new Date(1_000_000).toISOString(), 'stamped before the first request');
  assert.equal(file.partnerTag, TAG);
  assert.deepEqual(Object.keys(file.items), asinsN(25));
  assert.deepEqual(file.items.B0IMG00000, sized('B0IMG00000'));
  assert.deepEqual(file.missing, []);
  assert.equal(dropped, 0);
});

test('fetcher: a token is replaced only near its expiry', async () => {
  const api = fakeApi({ token: () => ({ status: 200, json: { access_token: TOKEN, expires_in: 300 } }) });
  await run(api, asinsN(30));
  assert.deepEqual(api.marks.map((m) => m.kind), ['token', 'items', 'token', 'sleep', 'items', 'token', 'sleep', 'items']);
});

test('fetcher: a 429 backs off and retries a bounded number of times, then fails naming the batch', async () => {
  const flaky = fakeApi({ reply: (body, n) => (n < 2 ? { status: 429, json: {} } : ok(body.itemIds.map((a) => item(a)))) });
  const { file } = await run(flaky, asinsN(3));
  assert.equal(Object.keys(file.items).length, 3);
  assert.deepEqual(flaky.marks.map((m) => (m.kind === 'sleep' ? m.ms : m.kind)), ['token', 'items', 2000, 'items', 4000, 'items']);

  const stuck = fakeApi({ reply: () => ({ status: 429, json: {} }) });
  await assert.rejects(run(stuck, asinsN(3)), /^Error: getItems batch 1 of 1: HTTP 429 after 3 retries$/);
  assert.deepEqual(stuck.marks.map((m) => (m.kind === 'sleep' ? m.ms : m.kind)), ['token', 'items', 2000, 'items', 4000, 'items', 8000, 'items']);

  const down = fakeApi({ reply: (body, n) => (n === 1 ? { status: 500, json: {} } : ok([])) });
  await assert.rejects(run(down, asinsN(25)), /^Error: getItems batch 2 of 3: HTTP 500$/);
});

test('fetcher: drops each bad image entry and counts it; an item with no photo is only missing', async () => {
  const bad = {
    B0BAD00001: { url: 'http://m.media-amazon.com/images/I/a.jpg' },
    B0BAD00002: { url: 'https://images-na.ssl-images-amazon.com/images/I/a.jpg' },
    B0BAD00003: { url: 'https://m.media-amazon.com.evil.com/images/I/a.jpg' },
    B0BAD00004: { url: 'https://m.media-amazon.com@evil.com/images/I/a.jpg' },
    B0BAD00005: { url: 'https://m.media-amazon.com/images/I/a".jpg' },
    B0BAD00006: { url: 'https://m.media-amazon.com/images/I/a<b>.jpg' },
    B0BAD00007: { url: 'https://m.media-amazon.com/images/I/a b.jpg' },
    B0BAD00008: { url: 'https://m.media-amazon.com/images/I/a\\b.jpg' },
    B0BAD00009: { url: 'https://m.media-amazon.com/images/I/../a.jpg' },
    B0BAD00010: { url: 'https://m.media-amazon.com/images/I/a.jpg?x=1' },
    B0BAD00011: { url: 'https://m.media-amazon.com/images/I/a.jpg#x' },
    B0BAD00012: { url: 'https://m.media-amazon.com/images/G/a.jpg' },
    B0BAD00013: { url: 'javascript:alert(1)//m.media-amazon.com/images/I/a.jpg' },
    B0BAD00014: { width: 0 },
    B0BAD00015: { height: -5 },
    B0BAD00016: { width: 1.5 },
    B0BAD00017: { width: '160' },
    B0BAD00018: { height: 100000 },
    B0BAD00019: { width: 600 },
  };
  const asked = ['B0GOOD0001', ...Object.keys(bad), 'B0NOPIC001', 'B0NOLARGE1'];
  const api = fakeApi({
    reply: (body) => ok(body.itemIds.map((a) => (a === 'B0NOPIC001' ? { asin: a } : a === 'B0NOLARGE1' ? { asin: a, images: { primary: { medium: sized(a).medium } } } : item(a, bad[a])))),
  });
  const { file, dropped } = await run(api, asked);
  assert.deepEqual(Object.keys(file.items), ['B0GOOD0001']);
  assert.equal(dropped, Object.keys(bad).length + 1);
  assert.deepEqual(file.missing, asked.slice(1));
});

test('fetcher: an ASIN we did not ask for, or one answered twice, is ignored and counted', async () => {
  const api = fakeApi({ reply: (body) => ok([item('B0NOTASKED'), item(body.itemIds[0]), item(body.itemIds[0], { url: amz('other') })]) });
  const { file, dropped } = await run(api, ['B0ASKED001']);
  assert.deepEqual(Object.keys(file.items), ['B0ASKED001']);
  assert.deepEqual(file.items.B0ASKED001, sized('B0ASKED001'));
  assert.equal(dropped, 2);
});

test('fetcher: the secret and the token never appear in an error or a logged line', async () => {
  const echo = { status: 400, json: { message: `bad client_secret ${SECRET}`, token: TOKEN } };
  const cases = [
    fakeApi({ token: () => echo }),
    fakeApi({ token: () => ({ status: 200, text: `{"access_token":"${TOKEN}" ${SECRET}` }) }),
    fakeApi({ token: () => ({ status: 200, json: { note: SECRET } }) }),
    fakeApi({ reply: () => echo }),
    fakeApi({ reply: () => ({ status: 200, text: `oops ${TOKEN} ${SECRET}` }) }),
    fakeApi({ reply: () => ({ status: 429, json: echo.json }) }),
    fakeApi({ fail: Object.assign(new Error(`connect failed for ${SECRET} ${TOKEN}`), { cause: { code: `E ${SECRET}` } }) }),
  ];
  let n = 0;
  for (const api of cases) {
    const err = await run(api, asinsN(12)).then(() => null, (e) => e);
    assert.ok(err, 'each case fails');
    for (const line of [err.message, String(err.stack), ...api.lines]) {
      assert.ok(!line.includes(SECRET) && !line.includes(TOKEN), `leaked: ${line}`);
      n++;
    }
  }
  const good = fakeApi();
  await run(good, asinsN(12));
  for (const line of good.lines) assert.ok(!line.includes(SECRET) && !line.includes(TOKEN), line);
  assert.ok(n > cases.length);
});

test('fetcher command: credentials only from the environment, and the file only outside the repo', () => {
  const tool = path.join(ROOT, 'tools', 'creators-images.mjs');
  const env = { PATH: process.env.PATH };
  const go = (args, extra = {}) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', env: { ...env, ...extra } });
  const out = path.join(dir, 'cli', 'images.json');
  let r = go(['--catalog', FIXTURES, '--out', out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Set CREATORS_CLIENT_ID and CREATORS_CLIENT_SECRET in the environment/);
  r = go(['--catalog', FIXTURES, '--out', out, '--client-secret', SECRET], { CREATORS_CLIENT_ID: 'x' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Unknown option '--client-secret'/);
  r = go(['--catalog', FIXTURES, '--out', path.join(ROOT, 'images.json')], { CREATORS_CLIENT_ID: 'x', CREATORS_CLIENT_SECRET: SECRET });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is inside the repo/);
  assert.ok(!(r.stdout + r.stderr).includes(SECRET));
  assert.ok(!fs.existsSync(out));
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^creators-images\*\.json$/m);
});

test('fetcher: the file is written whole, by a rename', () => {
  const out = path.join(dir, 'atomic.json');
  writeAtomic(out, { a: 1 });
  writeAtomic(out, { a: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { a: 2 });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('atomic')), ['atomic.json']);
});

test('fetcher: the temp file must be new, so a link planted at its name is not followed', () => {
  const out = path.join(dir, 'planted.json');
  const target = path.join(dir, 'planted-target.txt');
  fs.writeFileSync(target, 'keep');
  fs.symlinkSync(target, `${out}.${process.pid}.tmp`);
  assert.throws(() => writeAtomic(out, { a: 1 }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
  assert.ok(!fs.existsSync(out));
});

test('fetcher: a 307 or 308 is refused, so neither the secret nor the token reaches its target', async () => {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits.push({ url: req.url, body, auth: req.headers.authorization ?? '' });
      if (req.url === '/token') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: TOKEN, token_type: 'bearer', expires_in: 3600 }));
      else if (req.url === '/sink') res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      else res.writeHead(Number(req.url.slice(1)), { location: '/sink' }).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const sunk = () => hits.filter((h) => h.url === '/sink');
  try {
    // The control: fetch's default follows a 307 and sends the body again.
    await globalThis.fetch(`${base}/307`, { method: 'POST', body: SECRET });
    assert.deepEqual(sunk().map((h) => h.body), [SECRET]);
    hits.length = 0;
    for (const code of [307, 308]) {
      const go = (token, items) => fetchImages({
        asins: asinsN(12), clientId: 'client-id', clientSecret: SECRET, partnerTag: TAG,
        fetch: (url, init) => globalThis.fetch(`${base}${url === TOKEN_URL ? token : items}`, init), now: Date.now, sleep: async () => {},
      }).then(() => null, (e) => e);
      let err = await go(`/${code}`, '/sink');
      assert.match(err?.message ?? '', /^token request: network error/);
      err = await go('/token', `/${code}`);
      assert.match(err?.message ?? '', /^getItems batch 1 of 2: network error/);
      assert.ok(!err.message.includes(SECRET) && !err.message.includes(TOKEN));
      assert.deepEqual(hits.map((h) => h.url), [`/${code}`, '/token', `/${code}`]);
      assert.deepEqual(sunk(), []);
      hits.length = 0;
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('fetcher command: the repo guard reads where the disk puts the file', () => {
  const inside = (f) => assert.equal(outsideRepo(f), false, `inside: ${f}`);
  const outside = (f) => assert.equal(outsideRepo(f), true, `outside: ${f}`);
  outside(path.join(dir, 'guard', 'a', 'b', 'images.json'));
  outside(path.join(ROOT, '..', 'images.json'));
  inside(ROOT);
  inside(path.join(ROOT, 'images.json'));
  inside(path.join(ROOT, '..images.json'));
  inside(path.join(ROOT, 'dist', 'new', 'images.json'));
  inside(path.join(ROOT.toUpperCase(), 'dist', 'images.json'));
  const links = path.join(dir, 'guard-links');
  fs.mkdirSync(links);
  fs.symlinkSync(ROOT, path.join(links, 'repo'));
  fs.symlinkSync(path.join(ROOT, 'no-such-folder'), path.join(links, 'dangling'));
  inside(path.join(links, 'repo', 'images.json'));
  inside(path.join(links, 'repo', 'dist', 'new', 'images.json'));
  inside(path.join(links, 'dangling', 'images.json'));
  const tool = path.join(ROOT, 'tools', 'creators-images.mjs');
  const r = spawnSync(process.execPath, [tool, '--catalog', FIXTURES, '--out', path.join(links, 'repo', 'images.json')], {
    encoding: 'utf8', env: { PATH: process.env.PATH, CREATORS_CLIENT_ID: 'x', CREATORS_CLIENT_SECRET: SECRET },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is inside the repo/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'images.json')));
});

// The build
const NOW = new Date();
const { rows } = loadCatalog(FIXTURES);
const ASINS = [...new Set(rows.map((r) => r.asin))];
const COVERED = ASINS.filter((_, i) => i % 3 === 0);
const photoFor = (asin) => sized(asin);
const writeImages = (name, data) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({ fetched_at: new Date(NOW.getTime() - 3600_000).toISOString(), partnerTag: TAG, items: Object.fromEntries(COVERED.map((a) => [a, photoFor(a)])), missing: [], ...data }));
  return file;
};
const FRESH = writeImages('fresh.json', {});
const IMAGES = Object.fromEntries(COVERED.map((a) => [a, photoFor(a)]));
const buildWith = (imagesPath, outName, now = NOW) => build({ catalogDir: FIXTURES, configPath: CONFIG_PATH, outDir: path.join(dir, outName), release: true, imagesPath, now });
const readAll = (out) => Object.fromEntries(walk(out).map((f) => [path.relative(out, f), fs.readFileSync(f, 'utf8')]));
const plainRes = buildFixtures();
after(() => fs.rmSync(plainRes.dir, { recursive: true, force: true }));
const plain = readAll(plainRes.out);
const photoRes = buildWith(FRESH, 'photos');
const photos = photoRes.errors.length ? {} : readAll(path.join(dir, 'photos'));
const pages = (files) => Object.entries(files).filter(([f]) => f.endsWith('.html'));
const cardsIn = (s) => [...s.matchAll(/<li class="card" data-asin="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)].map(([, asin, html]) => ({ asin, html }));
const imgTag = (asin) => { const p = photoFor(asin); return `<img src="${p.medium.url}" srcset="${p.medium.url} 160w, ${p.large.url} 500w" sizes="${PHOTO_SIZES}" width="160" height="160" alt="" decoding="async" loading="lazy">`; };

test('build with no --images: picks.js and the CSS ship as before the photo code, and nothing names a photo', () => {
  assert.deepEqual(plainRes.errors, []);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'picks.js'), 'utf8');
  const stripped = src.replace(PHOTO_LINES_RE, '').replace(HOSTED_LINES_RE, '');
  assert.ok(stripped.length < src.length && src.includes('// photos: start') && src.includes('// photos: end'));
  assert.equal(plain['assets/picks.js'], stripped);
  assert.doesNotMatch(stripped, /photo|it\.p\b|<img|'img'/);
  assert.equal(plain['assets/site.css'], fs.readFileSync(path.join(ROOT, 'src', 'site.css'), 'utf8'));
  for (const [f, s] of Object.entries(plain).filter(([f]) => /\.(html|css|js|json|xml|txt)$/.test(f))) {
    assert.doesNotMatch(s, /media-amazon|class="art photo"|class="pic"|<img\b|Product photos load/, f);
  }
  assert.ok(JSON.parse(plain['assets/picks.json']).items.every((it) => !Object.hasOwn(it, 'p')));
});

test('build with a fresh file: photos on the cards it covers, tiles on the rest, and the audit is clean', () => {
  assert.deepEqual(photoRes.errors, []);
  assert.deepEqual(photoRes.warnings, []);
  assert.equal(photoRes.photos, rows.filter((r) => COVERED.includes(r.asin)).length);
  let withPhoto = 0;
  let withTile = 0;
  for (const [f, s] of pages(photos)) {
    for (const { asin, html } of cardsIn(s)) {
      const href = `https://www.amazon.com/dp/${asin}?tag=${TAG}`;
      assert.ok(html.includes(`<a class="buy" href="${href}" data-asin="${asin}" rel="sponsored nofollow noopener" target="_blank">`), `${f} ${asin}`);
      if (COVERED.includes(asin)) {
        withPhoto++;
        assert.match(html, new RegExp(`^<div class="art photo" aria-hidden="true"><a class="pic" href="${href.replace(/[?.]/g, '\\$&')}" data-asin="${asin}" rel="sponsored nofollow noopener" target="_blank" tabindex="-1">`), `${f} ${asin}`);
        assert.ok(html.includes(`${imgTag(asin)}</a>`), `${f} ${asin}`);
        assert.ok(!html.includes('class="disc"'), `${f} ${asin}`);
      } else {
        withTile++;
        assert.match(html, /^<div class="art k-[a-z]+" aria-hidden="true"><span class="disc">/, `${f} ${asin}`);
        assert.ok(!html.includes('<img'), `${f} ${asin}`);
      }
    }
    assert.ok(Buffer.byteLength(s) < 100 * 1024, `${f} is ${Buffer.byteLength(s)} bytes`);
  }
  assert.ok(withPhoto > 20 && withTile > 40, `${withPhoto} photo cards, ${withTile} tiles`);
  const ranked = cardsIn(photos['gift-exchange/best/index.html']).filter((c) => COVERED.includes(c.asin));
  assert.ok(ranked.length && ranked.every((c) => /<\/a><span class="rank tone-[a-z-]+">\d+<\/span><\/div>/.test(c.html)), 'ranked photo cards keep their rank badge');
  assert.match(photos['about/index.html'], /so the right tag goes on your Amazon link\. Product photos load from Amazon's image servers, so your browser asks Amazon for them when a page opens\.<\/p>/);
  assert.doesNotMatch(plain['about/index.html'], /Product photos/);
  assert.match(photos['assets/site.css'], /\.pic img \{ display: block; width: 100%; height: 100%; object-fit: contain; \}/);
  const json = JSON.parse(photos['assets/picks.json']);
  for (const it of json.items) assert.deepEqual(it.p, COVERED.includes(it.a) ? photoFor(it.a) : undefined, it.a);
  assert.deepEqual(auditFiles(photos, config, IMAGES), []);
});

// A fake DOM just big enough for picks.js, with a parent link for closest().
class Node {
  constructor(tag) { Object.assign(this, { tag, attrs: {}, children: [], dataset: {}, textContent: '', value: '' }); this.classList = { add: (...c) => { this.attrs.class = [this.attrs.class, ...c].filter(Boolean).join(' '); } }; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  append(...k) { for (const c of k) { if (c instanceof Node) c.parent = this; this.children.push(c); } }
  replaceChildren(...k) { this.children = []; this.append(...k); }
  addEventListener() {}
  focus() {}
}
const find = (n, pred, out = []) => { if (n instanceof Node) { if (pred(n)) out.push(n); n.children.forEach((c) => find(c, pred, out)); } return out; };
async function drawCards(files, search, ids) {
  const els = Object.fromEntries(ids.map((id) => [id, new Node(id)]));
  if (els.q) els.q.form = new Node('form');
  (els.finder || els.q).dataset.src = '/assets/picks.json';
  vm.runInNewContext(files['assets/picks.js'], {
    document: { getElementById: (id) => els[id] || null, createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t) },
    fetch: async () => ({ ok: true, json: async () => JSON.parse(files['assets/picks.json']) }),
    location: { search, pathname: '/finder/', origin: config.baseUrl }, history: { replaceState() {} }, URLSearchParams, setTimeout, clearTimeout,
  });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return find(els.finder || els.results, (n) => n.tag === 'li' && n.attrs.class === 'card');
}

test('script-drawn cards: the same photo markup on covered picks, tiles on the rest, and ?ch= retags the photo link', async () => {
  const json = JSON.parse(photos['assets/picks.json']);
  const cards = [];
  for (const l of json.lanes) {
    const it = json.items.find((x) => x.l === l.id);
    cards.push(...await drawCards(photos, `?for=${l.id}&budget=${Math.max(...json.items.filter((x) => x.l === l.id).map((x) => x.b))}&like=${it.g ? `age-${it.g[0]}` : 'any'}`, ['finder']));
  }
  cards.push(...await drawCards(photos, `?q=${encodeURIComponent(json.items[0].t.split(/\s+/).find((w) => w.length >= 3))}`, ['q', 'results', 'search-status']));
  const covered = cards.filter((c) => COVERED.includes(c.attrs['data-asin']));
  assert.ok(covered.length >= 3 && covered.length < cards.length, `${covered.length} of ${cards.length}`);
  const site = photos['assets/site.js'];
  for (const card of cards) {
    const asin = card.attrs['data-asin'];
    const [art] = card.children;
    const href = `https://www.amazon.com/dp/${asin}?tag=${TAG}`;
    if (!COVERED.includes(asin)) {
      assert.match(art.attrs.class, /^art k-[a-z]+$/);
      assert.equal(find(card, (n) => n.tag === 'img').length, 0);
      continue;
    }
    assert.equal(art.attrs.class, 'art photo');
    assert.equal(art.attrs['aria-hidden'], 'true');
    const [pic] = art.children;
    assert.deepEqual(pic.attrs, { class: 'pic', href, 'data-asin': asin, rel: 'sponsored nofollow noopener', target: '_blank', tabindex: '-1' });
    const p = photoFor(asin);
    assert.deepEqual(pic.children[0].attrs, {
      src: p.medium.url, srcset: `${p.medium.url} 160w, ${p.large.url} 500w`, sizes: PHOTO_SIZES, width: '160', height: '160', alt: '', decoding: 'async', loading: 'lazy',
    });
    assert.equal(find(card, (n) => n.tag === 'a' && n.attrs.class === 'buy')[0].attrs.href, href);
    // The channel script's click handler, run as shipped, on a click that lands on the photo.
    const listeners = {};
    class Element {}
    const node = (n) => Object.assign(new Element(), { dataset: n.dataset, href: n.attrs.href, tag: n.tag, parent: n.parent && node(n.parent) });
    const img = node(pic.children[0]);
    img.closest = function closest(sel) { assert.equal(sel, 'a[data-asin]'); for (let x = this; x; x = x.parent) if (x.tag === 'a' && x.dataset.asin) return x; return null; };
    vm.runInNewContext(site, { location: { search: '?ch=reddit' }, URLSearchParams, sessionStorage: { getItem: () => null, setItem() {} }, Element, document: { addEventListener: (t, fn) => { listeners[t] = fn; } } });
    listeners.click({ target: img });
    assert.equal(img.parent.href, `https://www.amazon.com/dp/${asin}?tag=${config.tags.reddit}`);
  }
});

test('build refuses a stale, future, wrong-tag or bad file, and writes nothing', () => {
  const hour = 3600_000;
  const cases = [
    [{ fetched_at: new Date(NOW.getTime() - 20 * hour - 1000).toISOString() }, /fresh\d\.json: fetched_at \S+ is 20\.0 hours old, over the 20-hour limit; fetch the images again/],
    [{ fetched_at: new Date(NOW.getTime() - 30 * hour).toISOString() }, /is 30\.0 hours old, over the 20-hour limit/],
    [{ fetched_at: new Date(NOW.getTime() + 1000).toISOString() }, /fetched_at \S+ is in the future/],
    [{ fetched_at: '2026-12-02 20:00' }, /fetched_at "2026-12-02 20:00" is not a UTC time/],
    [{ partnerTag: 'someoneelse-20' }, /partnerTag "someoneelse-20" is not the config's default tag "pressuregifts-20"/],
    [{ items: { [COVERED[0]]: sized(COVERED[0], { url: 'https://m.media-amazon.com.evil.com/images/I/a.jpg' }) } }, new RegExp(`items\\.${COVERED[0]} medium url "https://m\\.media-amazon\\.com\\.evil\\.com/images/I/a\\.jpg" is not an https://m\\.media-amazon\\.com/images/I/ image URL`)],
    [{ items: { [COVERED[0]]: sized(COVERED[0], {}, { url: 'https://m.media-amazon.com/images/I/a".jpg' }) } }, /large url .* is not an https/],
    [{ items: { [COVERED[0]]: sized(COVERED[0], { height: 0 }) } }, /medium height 0 is not a whole number from 1 to 3000/],
    [{ items: { 'not-an-asin': sized('x') } }, /items\.not-an-asin is not an ASIN/],
    [{ items: [] }, /items must be an object/],
  ];
  cases.forEach(([data, re], i) => {
    const out = `refused-${i}`;
    const r = buildWith(writeImages(`fresh${i}.json`, data), out);
    assert.ok(r.errors.some((e) => re.test(e)), `case ${i}: expected ${re}, got:\n${r.errors.join('\n')}`);
    assert.ok(!fs.existsSync(path.join(dir, out)), `case ${i} wrote files`);
  });
  const notJson = path.join(dir, 'not.json');
  fs.writeFileSync(notJson, '{');
  assert.match(buildWith(notJson, 'refused-json').errors.join('\n'), /not\.json: not readable JSON/);
  assert.deepEqual(buildWith(writeImages('edge.json', { fetched_at: new Date(NOW.getTime() - 20 * hour).toISOString() }), 'edge').errors, [], 'exactly 20 hours old still builds');
});

test('the audit allows a photo only as its card\'s own <img> from the file, and nowhere else', () => {
  const PAGE = 'gift-exchange/under-25/index.html';
  const asin = cardsIn(photos[PAGE]).find((c) => COVERED.includes(c.asin)).asin;
  const other = cardsIn(photos[PAGE]).find((c) => !COVERED.includes(c.asin)).asin;
  const p = photoFor(asin);
  const tag = imgTag(asin);
  const plant = (rel, fn) => {
    const next = fn(photos[rel]);
    assert.notEqual(next, photos[rel], `the break in ${rel} did not land`);
    return auditFiles({ ...photos, [rel]: next }, config, IMAGES);
  };
  const caught = (errors, re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re}, got:\n${errors.join('\n') || '(none)'}`);
  const host = /names an Amazon image or ad host/;
  const page = (fn) => plant(PAGE, fn);
  caught(plant('assets/site.css', (s) => `${s}.x { background: url(${p.medium.url}) }`), host);
  caught(plant('assets/site.css', (s) => `${s}.x { background: url(${p.medium.url}) }`), /loads https:\/\/m\.media-amazon\.com\S+ from another host/);
  caught(page((s) => s.replace('</head>', `<link rel="preload" as="image" href="${p.large.url}"></head>`)), host);
  caught(page((s) => s.replace('</head>', `<meta property="og:image" content="${p.large.url}"></head>`)), host);
  caught(page((s) => s.replace(tag, tag.replace('<img ', `<img data-big="${p.large.url}" `))), /has an Amazon <img>/);
  caught(page((s) => s.replace(tag, tag.replace(p.medium.url, amz('notinthefile')))), /has an Amazon <img>/);
  caught(page((s) => s.replace(tag, tag.replace(p.medium.url, amz('notinthefile')))), /loads https:\/\/m\.media-amazon\.com\/images\/I\/notinthefile\.jpg from another host/);
  caught(page((s) => s.replace(tag, tag.replace(`${p.large.url} 500w`, `${amz('notinthefile')} 500w`))), host);
  caught(page((s) => s.replace(tag, tag.replace(p.medium.url, p.medium.url.replace('.jpg', '&#46;jpg')))), /has an Amazon <img>/);
  // The photo's other attributes still count toward its card's price check.
  for (const attr of ['alt="Only $5"', 'title="$19.99"', 'data-p="&#36;5"']) {
    caught(page((s) => s.replace(tag, tag.replace('alt=""', attr))), /a card shows "\$" and a digit/);
  }
  // The srcset must be the one the page writes, byte for byte: a browser decodes the entity into a third URL.
  const sneak = (s) => s.replace(tag, tag.replace(`${p.medium.url} 160w, `, `${p.medium.url} 160w&#44;https://evil.example/x.jpg 2w, `));
  caught(page(sneak), /has an Amazon <img>/);
  caught(page(sneak), /loads https:\/\/evil\.example\/x\.jpg from another host/);
  caught(page((s) => s.replace(new RegExp(`(<li class="card" data-asin="${other}"[^>]*>)<div class="art [^"]+" aria-hidden="true"><span class="disc">`), `$1<div class="art photo" aria-hidden="true">${tag}<span class="disc">`)), host);
  caught(page((s) => s.replace('</footer>', `${tag}</footer>`)), /has an Amazon <img>/);
  caught(page((s) => s.replace('</main>', `<script>const u = '${p.medium.url}';</script></main>`)), host);
  caught(page((s) => s.replace('</main>', `<script>const u = '${p.medium.url}';</script></main>`)), /names https:\/\/m\.media-amazon\.com/);
  caught(page((s) => s.replace('</main>', `<a href="${p.large.url}" rel="sponsored nofollow noopener" target="_blank">x</a></main>`)), /outbound link is not amazon\.com\/dp/);
  caught(page((s) => s.replace('<p class="blurb">', `<p class="blurb">${p.medium.url} `)), host);
  caught(plant('assets/picks.js', (s) => s.replace("'See it on Amazon'", `'${p.medium.url}'`)), /assets\/picks\.js: names an Amazon image or ad host/);
  const json = (fn) => plant('assets/picks.json', (s) => { const d = JSON.parse(s); fn(d); return JSON.stringify(d); });
  caught(json((d) => { d.items.find((it) => it.a === other).p = p; }), new RegExp(`card ${other} has a photo that is not the one the --images file holds for it`));
  caught(json((d) => { d.items.find((it) => it.a === other).p = p; }), /a script-drawn card has a <img> that is not its photo from the --images file/);
  caught(json((d) => { d.items.find((it) => it.a === asin).p.medium.url = amz('notinthefile'); }), /has a photo that is not the one the --images file holds/);
  caught(json((d) => { d.items.find((it) => it.a === asin).p.medium.url = amz('notinthefile'); }), /a script-drawn card has a <img> that is not its photo/);
  caught(json((d) => { d.cover = p.medium.url; }), /assets\/picks\.json: names an Amazon image or ad host/);
  caught(json((d) => { d.items.find((it) => it.a === other).t += ` ${p.medium.url}`; }), /assets\/picks\.json: names an Amazon image or ad host/);
  // The same page with no images given: its photos are errors, as they are today.
  caught(auditFiles(photos, config), host);
  caught(auditFiles(photos, config), /has an Amazon <img>/);
  caught(auditFiles(photos, config), /a script-drawn card has a <img>/);
});
