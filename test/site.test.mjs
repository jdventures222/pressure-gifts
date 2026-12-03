// Checks the built site against Amazon's rules and the brief: links, prices, images, disclosure, dashes, pages.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loadCatalog, LANE_BUDGETS, auditFiles } from '../build.mjs';
import { TODAY_JS, FOOTER_LINE, AUDIENCE_LINE, STRIP_LINE, TONES } from '../src/render.mjs';
import { ROOT, FIXTURES, CONFIG_PATH, buildFixtures, walk, writeConfig, tmpDir } from './helpers.mjs';

const TAGS = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).tags; // only our own tags, never a made-up one
const cfgDir = tmpDir();
const res = buildFixtures(writeConfig(cfgDir, TAGS));
after(() => {
  fs.rmSync(res.dir, { recursive: true, force: true });
  fs.rmSync(cfgDir, { recursive: true, force: true });
});
const read = (rel) => fs.readFileSync(path.join(res.out, rel), 'utf8');
const files = walk(res.out).map((f) => path.relative(res.out, f));
const pages = files.filter((f) => f.endsWith('.html')).map((f) => ({ f, s: read(f) }));
const { rows } = loadCatalog(FIXTURES);
const cardsOf = (s) => [...s.matchAll(/<li class="card" data-asin="([^"]+)"[\s\S]*?<\/li>/g)];
const LINK = /^https:\/\/www\.amazon\.com\/dp\/(B0[0-9A-Z]{8}|[0-9]{9}[0-9X])\?tag=([^&"]+)$/;
const PIN_OF = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'static', 'pins', 'pins.json'), 'utf8')).pins
  .map((p) => [`${new URL(p.link).pathname.slice(1)}index.html`, p]));

test('the fixture build succeeds and writes the expected pages', () => {
  assert.deepEqual(res.errors, []);
  for (const f of ['index.html', 'about/index.html', 'finder/index.html', 'search/index.html', '404.html',
    'gift-exchange/index.html', 'gift-exchange/under-25/index.html', 'gift-exchange/best/index.html',
    'toys/age-0/index.html', 'toys/age-12/index.html', 'toys/under-25/age-3/index.html',
    'kitchen/under-100/index.html', 'sitemap.xml', 'robots.txt', 'CNAME', '.nojekyll', 'assets/picks.json']) {
    assert.ok(files.includes(f), `missing ${f}`);
  }
});

test('every outbound link is a plain amazon.com/dp link carrying a tag from config', () => {
  let n = 0;
  for (const { f, s } of pages) {
    for (const [a] of s.matchAll(/<a\b[^>]*>/g)) {
      const href = a.match(/\bhref="([^"]*)"/)?.[1] ?? '';
      if (href.startsWith('/') && !href.startsWith('//')) continue; // same site
      if (href.startsWith('#')) continue;
      if (href.startsWith('https://www.pinterest.com/pin/create/button/?') && a === `<a href="${href}" target="_blank" rel="noopener">`) {
        const q = new URL(href.replace(/&amp;/g, '&')).searchParams;
        const pin = PIN_OF.get(f);
        const { baseUrl } = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        assert.ok(pin && q.get('url') === pin.link && q.get('media') === `${baseUrl}/pins/${pin.id}.png`, `${f}: save link names another page or image: ${href}`);
        continue;
      }
      n++;
      const m = href.match(LINK);
      assert.ok(m, `${f}: outbound link ${href}`);
      assert.ok(Object.values(TAGS).includes(m[2]), `${f}: tag ${m[2]} is not in config`);
      assert.match(a, /\brel="sponsored nofollow noopener"/, `${f}: ${a}`);
      assert.match(a, /\btarget="_blank"/, `${f}: ${a}`);
    }
  }
  assert.ok(n > 0, 'no outbound links found');
  const data = JSON.parse(read('assets/picks.json'));
  assert.equal(data.tag, TAGS.default);
  for (const it of data.items) assert.match(`https://www.amazon.com/dp/${it.a}?tag=${data.tag}`, LINK);
});

test('no product card shows a $ followed by a digit', () => {
  let n = 0;
  for (const { f, s } of pages) for (const [c] of cardsOf(s)) { n++; assert.doesNotMatch(c, /\$\s*\d/, `${f}: ${c}`); }
  assert.ok(n > 0, 'no cards found');
});

test('no <img> or CSS url() points at an Amazon host, and no file names an Amazon image host', () => {
  for (const f of files.filter((x) => /\.(html|css|js|json)$/.test(x))) {
    const s = read(f);
    for (const [tag] of s.matchAll(/<(img|source)\b[^>]*>/gi)) assert.doesNotMatch(tag, /amazon/i, `${f}: ${tag}`);
    for (const [, u] of s.matchAll(/url\(([^)]*)\)/gi)) assert.doesNotMatch(u, /amazon/i, `${f}: url(${u})`);
    assert.doesNotMatch(s, /media-amazon\.com|images-amazon\.com|ssl-images-amazon/i, f);
  }
});

test('every page has the footer disclosure sentence and the disclosure strip above the header', () => {
  const strip = new RegExp(`<body>[\\s\\S]*?<div class="strip"><div class="wrap"><span>${STRIP_LINE.replace('.', '\\.')}</span> <a href="/about/">How this works</a></div></div>\\s*<header class="site">`);
  const FOOTER = 'As an Amazon Associate we earn from qualifying purchases.'; // spelled out, not read from the template
  assert.equal(STRIP_LINE, 'We earn a commission when you buy through our links.');
  assert.equal(FOOTER_LINE, FOOTER);
  for (const { f, s } of pages) {
    const footer = s.match(/<footer[\s\S]*<\/footer>/)?.[0] ?? '';
    assert.ok(footer.includes(FOOTER), `${f}: footer disclosure missing`);
    assert.match(s, strip, `${f}: disclosure strip missing or not directly above the header`);
  }
});

test('within each lane, the budget pages together list every item exactly once', () => {
  for (const lane of Object.keys(LANE_BUDGETS)) {
    const seen = files.filter((f) => new RegExp(`^${lane}/under-\\d+/index\\.html$`).test(f))
      .flatMap((f) => cardsOf(read(f)).map((m) => m[1]));
    const expected = rows.filter((r) => r.lane === lane).map((r) => r.asin);
    assert.ok(expected.length > 0, lane);
    assert.deepEqual(seen.sort(), expected.sort(), lane);
  }
});

test('no em dash or en dash in any generated file', () => {
  for (const f of files) assert.doesNotMatch(read(f), /[\u2013\u2014]/, f);
});

test('every page is under 100 KB, and every page but 404, search and the Secret Santa reveal has a canonical URL on baseUrl', () => {
  const { baseUrl } = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  for (const { f, s } of pages) {
    assert.ok(Buffer.byteLength(s) < 100 * 1024, `${f} is ${Buffer.byteLength(s)} bytes`);
    if (f === '404.html' || f.startsWith('search/') || f.startsWith('secret-santa/reveal/')) assert.match(s, /<meta name="robots" content="noindex">/, f);
    else assert.ok(s.includes(`<link rel="canonical" href="${baseUrl}/${f.replace(/index\.html$/, '')}">`), `${f}: canonical`);
  }
  const sitemap = read('sitemap.xml');
  assert.equal((sitemap.match(/<loc>/g) || []).length, pages.length - 3);
  assert.ok(read('robots.txt').includes(`Sitemap: ${baseUrl}/sitemap.xml`));
  assert.equal(read('CNAME'), new URL(baseUrl).host);
  assert.equal(read('.nojekyll'), '');
});

test('a toy shows on every age page in its range and nowhere else', () => {
  const has = (a, asin) => files.includes(`toys/age-${a}/index.html`) && cardsOf(read(`toys/age-${a}/index.html`)).some((m) => m[1] === asin);
  for (let a = 0; a <= 12; a++) assert.equal(has(a, 'B0TEST0025'), a >= 3 && a <= 6, `age ${a}`); // ages [3, 6]
  assert.ok(has(12, 'B0TEST0031')); // ages [8, 99]
});

test('toys age-and-budget guides exist only where at least 3 picks match', () => {
  const toys = rows.filter((r) => r.lane === 'toys');
  for (const b of LANE_BUDGETS.toys) {
    for (let a = 0; a <= 12; a++) {
      const n = toys.filter((t) => t.budget === b && t.ages[0] <= a && a <= t.ages[1]).length;
      const f = `toys/under-${b}/age-${a}/index.html`;
      assert.equal(files.includes(f), n >= 3, f);
      if (n >= 3) assert.equal(cardsOf(read(f)).length, n, f);
    }
  }
});

test('best pages list the rows flagged top, else the first 10 rows, plus a buying guide', () => {
  const ranked = (lane) => cardsOf(read(`${lane}/best/index.html`).match(/<ol class="picks">[\s\S]*?<\/ol>/)[0]).map((m) => m[1]);
  assert.deepEqual(ranked('kitchen'), ['B0TEST0041', 'B0TEST0043']);
  assert.deepEqual(ranked('gift-exchange'), rows.filter((r) => r.lane === 'gift-exchange').slice(0, 10).map((r) => r.asin));
  for (const lane of Object.keys(LANE_BUDGETS)) {
    const guide = read(`${lane}/best/index.html`).match(/<h2 id="h-guide">How to choose<\/h2>([\s\S]*?)<\/section>/)[1];
    const paras = (guide.match(/<p>/g) || []).length;
    assert.ok(paras >= 4 && paras <= 6, `${lane}: ${paras} paragraphs`);
  }
});

test('the about page says the site is for adult gift shoppers', () => {
  assert.ok(read('about/index.html').includes(AUDIENCE_LINE));
  assert.match(AUDIENCE_LINE, /adult gift shoppers/);
});

test('Today\'s picks shows 6 of its pool, the same set all day, a different set on another day', () => {
  const pool = cardsOf(read('index.html').match(/<ul class="picks" id="today">[\s\S]*?<\/ul>/)[0]).map((m) => m[1]);
  assert.ok(pool.length > 6);
  const shown = (iso) => {
    const kids = pool.map((asin) => ({ asin, hidden: false }));
    const RealDate = Date;
    const FakeDate = class extends RealDate { constructor() { super(`${iso}T12:00:00`); } };
    vm.runInNewContext(TODAY_JS, { Date: FakeDate, String, Math, document: { getElementById: () => ({ children: kids }) } });
    return kids.filter((k) => !k.hidden).map((k) => k.asin).join();
  };
  assert.equal(shown('2026-12-05').split(',').length, 6);
  assert.equal(shown('2026-12-05'), shown('2026-12-05'));
  const days = new Set(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map(shown));
  assert.ok(days.size > 1, 'the set never changes across five days');
});

test('the channel script swaps the tag at click time and keeps a plain amazon.com URL', () => {
  const src = read('assets/site.js');
  const click = (search, storage) => {
    const listeners = {};
    class Element {}
    const a = Object.assign(new Element(), { dataset: { asin: 'B0TEST0001' }, href: `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.default}` });
    a.closest = () => a;
    vm.runInNewContext(src, { location: { search }, URLSearchParams, sessionStorage: storage, Element, document: { addEventListener: (t, fn) => { listeners[t] = fn; } } });
    listeners.click?.({ target: a });
    return a.href;
  };
  const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(click('?ch=x', store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.x}`);
  assert.equal(click('?ch=reddit', store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.reddit}`);
  assert.equal(click('?ch=rd', store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.reddit}`);
  for (const [long, short] of [['pinterest', 'pin'], ['tiktok', 'tt'], ['youtube', 'yt']]) {
    assert.equal(click(`?ch=${long}`, store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS[long]}`, long);
    assert.equal(click(`?ch=${short}`, store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS[long]}`, short);
  }
  assert.equal(click('?ch=x', broken), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.x}`);
  assert.equal(click('?ch=evil', store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.default}`);
  for (const odd of ['default', 'toString', '__proto__', 'constructor', 'hasOwnProperty'])
    assert.equal(click(`?ch=${odd}`, store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.default}`, odd);
  assert.equal(click('', store()), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.default}`);
  const s = store(); click('?ch=reddit', s);
  assert.equal(click('', s), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.reddit}`, 'later pages in the tab keep the channel');
  const p = store(); click('?ch=pin', p);
  assert.equal(click('', p), `https://www.amazon.com/dp/B0TEST0001?tag=${TAGS.pinterest}`, 'a short channel is kept under its long name');
});

// Design rules: tile text colors, self-hosted fonts, no emoji, page weight.
const hexLum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [hexLum(a), hexLum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test('budget tiles follow the tone order by band, with white or ink text as the design sets, each at least 4.5 to 1', () => {
  const css = read('assets/site.css');
  const root = Object.fromEntries([...css.match(/:root\s*{([^}]*)}/)[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2]]));
  const expected = { cranberry: 'white', 'tile-teal': 'white', plum: 'white', gold: 'ink', evergreen: 'white', tangerine: 'ink' };
  assert.deepEqual(TONES, Object.keys(expected));
  for (const [tone, text] of Object.entries(expected)) {
    const rule = css.match(new RegExp(`\\.tone-${tone}\\s*{([^}]*)}`))?.[1];
    assert.ok(rule, `no .tone-${tone} rule`);
    assert.equal(rule.match(/background:\s*var\(--([a-z-]+)\)/)?.[1], tone, `.tone-${tone} background`);
    assert.equal(rule.match(/(?:^|;)\s*color:\s*var\(--([a-z-]+)\)/)?.[1], text, `.tone-${tone} text color`);
    const ratio = contrast(root[tone], root[text]);
    assert.ok(ratio >= 4.5, `.tone-${tone}: ${ratio.toFixed(2)} to 1`);
  }
  const home = read('index.html');
  let n = 0;
  for (const lane of Object.keys(LANE_BUDGETS)) {
    for (const [, tone, b] of home.matchAll(new RegExp(`class="tile tone-([a-z-]+)" href="/${lane}/under-(\\d+)/"`, 'g'))) {
      n++;
      assert.equal(tone, TONES[LANE_BUDGETS[lane].indexOf(Number(b))], `${lane} under ${b}`);
    }
  }
  assert.ok(n >= 6, 'no tiles on the home page');
});

test('fonts are self-hosted: two woff2 files with their OFL licenses, no Google Fonts host and no third-party request', () => {
  const woff = files.filter((f) => f.endsWith('.woff2')).sort();
  assert.deepEqual(woff, ['fonts/bricolage-grotesque-latin.woff2', 'fonts/manrope-latin.woff2']);
  for (const f of woff) assert.equal(fs.readFileSync(path.join(res.out, f)).subarray(0, 4).toString('latin1'), 'wOF2', f);
  for (const f of ['fonts/OFL-BricolageGrotesque.txt', 'fonts/OFL-Manrope.txt']) assert.match(read(f), /SIL Open Font License/, f);
  const css = read('assets/site.css');
  const faces = css.match(/@font-face\s*{[^}]*}/g) || [];
  assert.ok(faces.length >= 2);
  for (const face of faces) for (const [, u] of face.matchAll(/url\(([^)]*)\)/g)) assert.match(u, /^\/fonts\/[a-z-]+\.woff2$/, u);
  for (const f of files.filter((x) => /\.(html|css|js|json|xml|txt)$/.test(x))) assert.doesNotMatch(read(f), /fonts\.googleapis|gstatic/i, f);
  for (const { f, s } of pages) {
    for (const [t] of s.matchAll(/<(?:script|img|iframe|source|link)\b[^>]*>/g)) {
      if (/rel="canonical"/.test(t)) continue;
      const u = t.match(/\b(?:src|href)="([^"]*)"/)?.[1];
      if (u !== undefined) assert.match(u, /^\/(?!\/)/, `${f}: ${t}`);
    }
  }
});

test('no emoji code points in any HTML page', () => {
  for (const { f, s } of pages) assert.doesNotMatch(s, /\p{Extended_Pictographic}|\p{Regional_Indicator}|\uFE0F/u, f);
});

test('each page plus the stylesheet stays under 100 KB', () => {
  const css = Buffer.byteLength(read('assets/site.css'));
  for (const { f, s } of pages) assert.ok(Buffer.byteLength(s) + css < 100 * 1024, `${f}: ${Buffer.byteLength(s) + css} bytes with CSS`);
});

test('the fixture build passes the output audit the build runs', () => {
  const cfg = { ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')), tags: TAGS };
  assert.deepEqual(auditFiles(Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(res.out, f))])), cfg), []);
});
