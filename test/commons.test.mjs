// Wikimedia Commons photos we host: the manifest's checks, which photo a card shows, the credit on each card and the
// credits page, the audit's rules for credit links, and the shipped photo files themselves.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { build, auditFiles, loadCatalog, loadCommons, jpegInfo } from '../build.mjs';
import { ROOT, FIXTURES, CONFIG_PATH, tmpDir, walk } from './helpers.mjs';

const dir = tmpDir();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const TAG = config.tags.default;
const NOW = new Date('2026-12-02T21:00:00.000Z');
const SAMPLE = fs.readFileSync(path.join(ROOT, 'test', 'photos', 'sample.jpg'));
const { width: SW, height: SH } = jpegInfo(SAMPLE);
const rows = loadCatalog(FIXTURES).rows;
const firstOf = (lane, skip = 0) => rows.filter((r) => r.lane === lane)[skip].asin;
const [A, B, C, X, W] = [firstOf('gift-exchange'), firstOf('toys'), firstOf('kitchen'), firstOf('gift-exchange', 1), firstOf('toys', 1)];
const SA = 'https://creativecommons.org/licenses/by-sa/4.0/';
const page = (asin) => `https://commons.wikimedia.org/wiki/File:Sample_${asin}.jpg`;
const entry = (asin, over = {}) => ({
  asin, file: `${asin}.jpg`, width: SW, height: SH, title: `File:Sample ${asin}.jpg`, author: 'Jo Lee', license: 'CC BY-SA 4.0',
  license_url: SA, source_url: page(asin), changes: 'cropped and resized', checked_at: '2026-12-02', ...over,
});

let n = 0;
// A manifest folder: commons.json plus each entry's photo (the sample unless bytes names other bytes for it).
function manifest(entries, bytes = {}) {
  const at = path.join(dir, `m${n++}`);
  fs.mkdirSync(at);
  const list = typeof entries === 'string' ? [] : entries;
  fs.writeFileSync(path.join(at, 'commons.json'), typeof entries === 'string' ? entries : JSON.stringify(entries));
  for (const e of list) if (e && typeof e.file === 'string' && !(e.file in bytes)) fs.writeFileSync(path.join(at, e.file), SAMPLE);
  for (const [f, b] of Object.entries(bytes)) if (b) fs.writeFileSync(path.join(at, f), b);
  return path.join(at, 'commons.json');
}
const amz = (id) => `https://m.media-amazon.com/images/I/${id}.jpg`;
function imagesFile(asins) {
  const file = path.join(dir, `images${n++}.json`);
  const items = Object.fromEntries(asins.map((a) => [a, { medium: { url: amz(`${a}m`), width: 160, height: 160 }, large: { url: amz(`${a}L`), width: 500, height: 500 } }]));
  fs.writeFileSync(file, JSON.stringify({ fetched_at: new Date(NOW.getTime() - 3600000).toISOString(), partnerTag: TAG, items }));
  return file;
}
function run({ photosPath, imagesPath = null, catalogDir = FIXTURES }) {
  const outDir = path.join(dir, `out${n++}`);
  const res = build({ catalogDir, configPath: CONFIG_PATH, outDir, release: true, photosPath, imagesPath, now: NOW });
  const files = fs.existsSync(outDir) ? Object.fromEntries(walk(outDir).map((f) => [path.relative(outDir, f), /\.jpg$/.test(f) ? fs.readFileSync(f) : fs.readFileSync(f, 'utf8')])) : {};
  return { res, files, outDir };
}
const cardsIn = (html) => [...html.matchAll(/<li class="card" data-asin="([^"]+)"[\s\S]*?<\/li>/g)].map(([h, asin]) => ({ asin, html: h }));
const cardOf = (files, asin) => cardsIn(files['index.html']).find((c) => c.asin === asin).html;
const credit = (asin) => `<a class="credit" href="/photo-credits/#p-${asin}">Photo credit</a>`;
const ownImg = (asin) => `<img src="/photos/${asin}.jpg" width="${SW}" height="${SH}" alt="" decoding="async" loading="lazy">`;

// JPEG segments planted after the start marker, for the metadata cases.
const seg = (marker, body) => { const b = Buffer.from(body, 'latin1'); const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(b.length + 2, 2); return Buffer.concat([h, b]); };
const planted = (s) => Buffer.concat([SAMPLE.subarray(0, 2), s, SAMPLE.subarray(2)]);

test('manifest: each bad form is refused with its error, and nothing is written', () => {
  const cases = [
    ['a license outside the set', [entry(A, { license: 'CC BY-SA 2.5', license_url: 'https://creativecommons.org/licenses/by-sa/2.5/' })], /\[0\] license "CC BY-SA 2\.5" is not one of CC0, Public domain, CC BY 2\.0/],
    ['a non-commercial license', [entry(A, { license: 'CC BY-NC 4.0', license_url: 'https://creativecommons.org/licenses/by-nc/4.0/' })], /license "CC BY-NC 4\.0" is not one of/],
    ['a deed on a lookalike host', [entry(A, { license_url: 'https://creativecommons.org.evil.example/licenses/by-sa/4.0/' })], /license_url ".*evil.*" is not the deed for CC BY-SA 4\.0/],
    ['another version\'s deed', [entry(A, { license_url: 'https://creativecommons.org/licenses/by-sa/3.0/' })], /is not the deed for CC BY-SA 4\.0/],
    ['a deed over http', [entry(A, { license_url: 'http://creativecommons.org/licenses/by-sa/4.0/' })], /is not the deed for CC BY-SA 4\.0/],
    ['a deed for public domain', [entry(A, { license: 'Public domain', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' })], /is not the deed for Public domain/],
    ['a source on a lookalike host', [entry(A, { source_url: `https://commons.wikimedia.org.evil.example/wiki/File:Sample_${A}.jpg` })], /source_url ".*" is not a https:\/\/commons\.wikimedia\.org\/wiki\/File: page/],
    ['a source over http', [entry(A, { source_url: page(A).replace('https:', 'http:') })], /is not a https:\/\/commons\.wikimedia\.org\/wiki\/File: page/],
    ['a source with a query', [entry(A, { source_url: `${page(A)}?uselang=en` })], /is not a https:\/\/commons\.wikimedia\.org\/wiki\/File: page/],
    ['a source that is not a file page', [entry(A, { source_url: 'https://commons.wikimedia.org/wiki/Category:Games' })], /is not a https:\/\/commons\.wikimedia\.org\/wiki\/File: page/],
    ['a source for another file', [entry(A, { source_url: 'https://commons.wikimedia.org/wiki/File:Other.jpg' })], /source_url is the page of "File:Other\.jpg", not of the title/],
    ['an ASIN not in the catalog', [entry('B0NOTINCAT')], /\[0\] asin "B0NOTINCAT" is not in the catalog/],
    ['an ASIN twice', [entry(A), entry(A)], /\[1\] asin .* already has a photo/],
    ['a missing photo file', [entry(A)], /file .*\.jpg is not beside the manifest/, { [`${A}.jpg`]: null }],
    ['a file named for another ASIN', [entry(A, { file: `${B}.jpg` })], new RegExp(`file "${B}\\.jpg" must be ${A}\\.jpg`)],
    ['a size the file does not have', [entry(A, { width: SW + 1 })], new RegExp(`is ${SW} x ${SH}, not ${SW + 1} x ${SH}`)],
    ['a size that is not a whole number', [entry(A, { height: 12.5 })], /width and height must be whole numbers from 1 to 1200/],
    ['markup in the author', [entry(A, { author: '<a href="x">Jo</a>' })], /author must be plain text, with no markup, quote or URL/],
    ['a URL in the author', [entry(A, { author: 'Jo Lee https://example.com' })], /author must be plain text/],
    ['a bare domain in the author', [entry(A, { author: 'Jo at www.example.com' })], /author must be plain text/],
    ['a quote in the author', [entry(A, { author: 'Jo "JL" Lee' })], /author must be plain text/],
    ['a quote in the title', [entry(A, { title: "File:Jo's cube.jpg", source_url: "https://commons.wikimedia.org/wiki/File:Jo's_cube.jpg" })], /title must be plain text/],
    ['an em dash in the author', [entry(A, { author: 'Jo \u2014 Lee' })], /author must not contain an em or en dash/],
    ['an en dash in the title', [entry(A, { title: 'File:Sample \u2013 1.jpg' })], /title must not contain an em or en dash/],
    ['an emoji in the author', [entry(A, { author: 'Jo \u{1F4F7}' })], /author must not contain an emoji/],
    ['a title that is not a file', [entry(A, { title: 'Sample photo', source_url: 'https://commons.wikimedia.org/wiki/File:Sample_photo' })], /title "Sample photo" is not a Commons file title/],
    ['an extra key', [{ ...entry(A), url: 'x' }], /key "url" is not allowed/],
    ['a missing key', [(({ changes, ...e }) => e)(entry(A))], /lacks changes/],
    ['a future check date', [entry(A, { checked_at: '2027-01-01' })], /checked_at "2027-01-01" is not a past date/],
    ['EXIF in the file', [entry(A)], /holds metadata \(a 0xE1 segment\)/, { [`${A}.jpg`]: planted(seg(0xe1, 'Exif\0\0MM')) }],
    ['XMP in the file', [entry(A)], /holds metadata \(a 0xE1 segment\)/, { [`${A}.jpg`]: planted(seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x/>')) }],
    ['an ICC profile in the file', [entry(A)], /holds metadata \(a 0xE2 segment\)/, { [`${A}.jpg`]: planted(seg(0xe2, 'ICC_PROFILE\0')) }],
    ['IPTC in the file', [entry(A)], /holds metadata \(a 0xED segment\)/, { [`${A}.jpg`]: planted(seg(0xed, 'Photoshop 3.0\0')) }],
    ['a comment in the file', [entry(A)], /holds metadata \(a 0xFE segment\)/, { [`${A}.jpg`]: planted(seg(0xfe, 'shot on a phone')) }],
    ['a JFIF thumbnail', [entry(A)], /an APP0 segment that is not a bare JFIF header/, { [`${A}.jpg`]: planted(seg(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\x01\x01\0\0\0')) }],
    ['bytes after the end', [entry(A)], /has bytes after its end/, { [`${A}.jpg`]: Buffer.concat([SAMPLE, Buffer.from('GPS 37.7N')]) }],
    ['a file that is not a JPEG', [entry(A)], /is not a JPEG/, { [`${A}.jpg`]: Buffer.from('\x89PNG\r\n\x1a\n', 'latin1') }],
    ['a manifest that is not an array', '{}', /must be an array of photo entries/],
    ['a manifest that is not JSON', 'not json', /not readable JSON/],
  ];
  for (const [what, entries, re, bytes] of cases) {
    const { res, outDir } = run({ photosPath: manifest(entries, bytes) });
    assert.ok(res.errors.some((e) => /^commons\.json: /.test(e) && re.test(e)), `${what}: ${res.errors.join(' | ')}`);
    assert.ok(!fs.existsSync(outDir), what);
  }
  const good = loadCommons(manifest([entry(A), entry(B, { license: 'Public domain', license_url: null }), entry(C, { license: 'CC0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' })]), rows, NOW);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(Object.keys(good.commons), [A, B, C]);
});

test('a fresh Amazon photo beats a Commons photo for the same ASIN, and a Commons photo beats the tile', () => {
  const { res, files } = run({ photosPath: manifest([entry(X), entry(B)]), imagesPath: imagesFile([X, C]) });
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  const x = cardOf(files, X);
  assert.ok(x.includes(`<img src="${amz(`${X}m`)}"`) && !x.includes('/photos/') && !x.includes('class="credit"'), x);
  assert.ok(cardOf(files, B).includes(ownImg(B)) && cardOf(files, B).includes(credit(B)));
  assert.ok(cardOf(files, C).includes(`<img src="${amz(`${C}m`)}"`));
  assert.match(cardOf(files, W), /<div class="art k-[a-z]+" aria-hidden="true"><span class="disc">/);
  assert.doesNotMatch(cardOf(files, W), /<img|class="credit"/);
  const items = Object.fromEntries(JSON.parse(files['assets/picks.json']).items.map((it) => [it.a, it]));
  assert.ok(items[X].p && !items[X].o);
  assert.deepEqual(items[B].o, { src: `/photos/${B}.jpg`, width: SW, height: SH });
  assert.ok(!items[B].p && !items[W].p && !items[W].o);
  assert.ok(files[`photos/${B}.jpg`] && !files[`photos/${X}.jpg`], 'only the photos a card shows ship');
  const credits = files['photo-credits/index.html'];
  assert.ok(credits.includes(`id="p-${B}"`) && !credits.includes(`id="p-${X}"`));
  assert.match(files['about/index.html'], /<p>We do not show a price for any gift\. Product photos come from Amazon, or from Wikimedia Commons where <a href="\/photo-credits\/">credited<\/a>\. Each link opens/);
  // With every Commons photo outranked by Amazon's, nothing is credited and the About page says so.
  const all = run({ photosPath: manifest([entry(X)]), imagesPath: imagesFile([X]) });
  assert.deepEqual(all.res.errors, []);
  assert.ok(!all.files['photo-credits/index.html'] && !all.files[`photos/${X}.jpg`]);
  assert.match(all.files['about/index.html'], /<p>We do not show a price for any gift\. Product photos come from Amazon\. Each link opens/);
});

const DEFAULT = [entry(A), entry(B, { license: 'Public domain', license_url: null, author: 'Unknown' }), entry(C, { license: 'CC0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' })];
const defaultPath = manifest(DEFAULT);
const plain = run({ photosPath: defaultPath });

test('default build: every Commons-photo card carries its credit link, and the credits page lists each photo with its links', () => {
  assert.deepEqual(plain.res.errors, []);
  assert.deepEqual(plain.res.warnings, []);
  let seen = 0;
  for (const [f, s] of Object.entries(plain.files).filter(([f]) => f.endsWith('.html'))) {
    for (const { asin, html } of cardsIn(s)) {
      const own = DEFAULT.some((e) => e.asin === asin);
      assert.equal(html.includes(ownImg(asin)), own, `${f} ${asin}`);
      assert.equal(html.includes(credit(asin)), own, `${f} ${asin}`);
      if (own) {
        seen++;
        assert.ok(html.includes(`<a class="pic" href="https://www.amazon.com/dp/${asin}?tag=${TAG}" data-asin="${asin}" rel="sponsored nofollow noopener" target="_blank" tabindex="-1">${ownImg(asin)}</a>`), `${f} ${asin}`);
        assert.match(html, new RegExp(`<span class="checked">Checked [A-Z][a-z]{2} \\d+ · ${credit(asin).replace(/[/.?]/g, '\\$&')}</span>`));
      }
    }
  }
  assert.ok(seen >= 3, `${seen} photo cards`);
  const credits = plain.files['photo-credits/index.html'];
  for (const e of DEFAULT) {
    const li = credits.match(new RegExp(`<li id="p-${e.asin}">[\\s\\S]*?</li>`))?.[0] ?? '';
    const title = rows.find((r) => r.asin === e.asin).title;
    assert.ok(li.includes(`<h2>${title.replace(/&/g, '&amp;').replace(/'/g, '&#39;')}</h2>`), li);
    assert.ok(li.includes(`<a href="${e.source_url}">${e.title}</a> by ${e.author}, `), li);
    assert.ok(li.includes(e.license_url ? `licensed under <a href="${e.license_url}">${e.license}</a>.` : 'in the public domain.'), li);
    assert.ok(li.includes('Changes: cropped and resized.'), li);
  }
  assert.match(plain.files['about/index.html'], /<p>We do not show a price or an Amazon photo for any gift\. Some gifts show a photo from Wikimedia Commons, used under its free license and credited on the <a href="\/photo-credits\/">Photo credits page<\/a>\. Each link opens/);
  assert.doesNotMatch(plain.files['about/index.html'], /Product photos/);
  assert.ok(plain.files['sitemap.xml'].includes(`<loc>${config.baseUrl}/photo-credits/</loc>`));
  assert.ok(plain.files['assets/site.css'].includes('.checked .credit'));
});

test('the audit refuses credit hosts anywhere but the credits page, any URL the manifest does not hold, and an uncredited photo', () => {
  const { commons } = loadCommons(defaultPath, rows, NOW);
  const files = { ...plain.files };
  assert.deepEqual(auditFiles(files, config, null, commons), []);
  const credits = files['photo-credits/index.html'];
  const plants = [
    ['index.html', (s) => s.replace('</main>', `<p><a href="${page(A)}">x</a></p></main>`), /^index\.html: outbound link is not amazon\.com\/dp with a configured tag: https:\/\/commons\.wikimedia\.org/],
    ['about/index.html', (s) => s.replace('</main>', `<p><a href="${SA}">x</a></p></main>`), /^about\/index\.html: outbound link is not amazon\.com\/dp with a configured tag: https:\/\/creativecommons\.org/],
    ['photo-credits/index.html', (s) => s.replace(page(A), 'https://commons.wikimedia.org/wiki/File:Other.jpg'), /^photo-credits\/index\.html: outbound link is not amazon\.com\/dp with a configured tag: https:\/\/commons\.wikimedia\.org\/wiki\/File:Other\.jpg/],
    ['photo-credits/index.html', (s) => s.replace(`<a href="${SA}">`, '<a href="https://creativecommons.org/licenses/by-sa/3.0/">'), /^photo-credits\/index\.html: outbound link is not amazon\.com\/dp with a configured tag: https:\/\/creativecommons\.org\/licenses\/by-sa\/3\.0\//],
    ['photo-credits/index.html', (s) => s.replace(`<a href="${page(A)}">`, `<a href="${page(A)}?x=1">`), /outbound link is not amazon\.com\/dp with a configured tag: https:\/\/commons\.wikimedia\.org\/wiki\/File:Sample_.*\?x=1/],
    ['photo-credits/index.html', (s) => s.replace('</main>', '<p><a href="https://example.com/">x</a></p></main>'), /^photo-credits\/index\.html: outbound link is not amazon\.com\/dp with a configured tag: https:\/\/example\.com\//],
    ['index.html', (s) => s.replace(credit(A), 'Photo credit'), new RegExp(`^index\\.html: card ${A} shows a hosted photo with no credit link`)],
    ['index.html', (s) => s.replace('</main>', `${ownImg(A)}</main>`), /^index\.html: has an <img> that is not its card's photo/],
    ['index.html', (s) => s.replace(ownImg(A), ownImg(A).replace(`/photos/${A}`, `/photos/${B}`)), /^index\.html: has an <img> that is not its card's photo/],
    ['assets/picks.json', (s) => s.replace(`"o":{"src":"/photos/${A}.jpg"`, `"o":{"src":"/photos/${B}.jpg"`), new RegExp(`^assets/picks\\.json: card ${A} has a hosted photo that is not the one the photo manifest holds for it`)],
    ['assets/picks.js', (s) => s.replace(/\n\s*checked\.append\([^\n]*\n/, '\n'), new RegExp(`^assets/picks\\.js: a script-drawn card lacks its hosted photo or that photo's credit link`)],
  ];
  for (const [f, fn, re] of plants) {
    const changed = fn(files[f]);
    assert.notEqual(changed, files[f], `the plant in ${f} must land: ${re}`);
    const errors = auditFiles({ ...files, [f]: changed }, config, null, commons);
    assert.ok(errors.some((e) => re.test(e)), `${re}: ${errors.join(' | ')}`);
  }
  // The same credit links audited with no manifest are ordinary outbound links again.
  assert.ok(auditFiles({ 'photo-credits/index.html': credits }, config).some((e) => /outbound link is not amazon\.com\/dp/.test(e)));
});

class Node {
  constructor(tag) { Object.assign(this, { tag: String(tag).toLowerCase(), attrs: {}, children: [], dataset: {}, textContent: '', value: '' }); this.classList = { add() {} }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...k) { this.children.push(...k); }
  replaceChildren(...k) { this.children = k; }
  addEventListener() {}
  focus() {}
}
const find = (x, pred, out = []) => { if (x instanceof Node) { if (pred(x)) out.push(x); x.children.forEach((c) => find(c, pred, out)); } return out; };
async function search(files, q) {
  const els = { q: new Node('input'), results: new Node('ul'), 'search-status': new Node('p') };
  els.q.form = new Node('form');
  els.q.dataset.src = '/assets/picks.json';
  vm.runInNewContext(files['assets/picks.js'], {
    document: { getElementById: (id) => els[id] || null, createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t) },
    fetch: async () => ({ ok: true, json: async () => JSON.parse(files['assets/picks.json']) }),
    location: { search: `?q=${encodeURIComponent(q)}`, pathname: '/search/', origin: config.baseUrl }, history: { replaceState() {} }, URLSearchParams, setTimeout, clearTimeout,
  });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return find(els.results, (x) => x.tag === 'li' && x.attrs.class === 'card');
}

test('script-drawn cards draw the Commons photo and its credit the same way as the server', async () => {
  for (const asin of [A, W]) {
    const title = rows.find((r) => r.asin === asin).title;
    const card = (await search(plain.files, title)).find((c) => c.attrs['data-asin'] === asin);
    assert.ok(card, `${asin} drawn`);
    const [art] = card.children;
    const [checked] = find(card, (x) => x.attrs.class === 'checked');
    if (asin === W) {
      assert.match(art.attrs.class, /^art k-[a-z]+$/);
      assert.equal(find(card, (x) => x.tag === 'img' || x.attrs.class === 'credit').length, 0);
      continue;
    }
    assert.equal(art.attrs.class, 'art photo');
    const [pic] = art.children;
    assert.deepEqual(pic.attrs, { class: 'pic', href: `https://www.amazon.com/dp/${asin}?tag=${TAG}`, 'data-asin': asin, rel: 'sponsored nofollow noopener', target: '_blank', tabindex: '-1' });
    assert.deepEqual(pic.children[0].attrs, { src: `/photos/${asin}.jpg`, width: String(SW), height: String(SH), alt: '', decoding: 'async', loading: 'lazy' });
    const [label, dot, link] = checked.children;
    assert.match(label, /^Checked [A-Z][a-z]{2} \d+$/);
    assert.equal(dot, ' · ');
    assert.deepEqual([link.tag, link.attrs, link.children], ['a', { class: 'credit', href: `/photo-credits/#p-${asin}` }, ['Photo credit']]);
    assert.ok(cardOf(plain.files, asin).includes(`<span class="checked">${label} · ${credit(asin)}</span>`), 'the server card says the same');
  }
});

// The real photos: the repo's manifest against the repo's catalog.
const PHOTOS = path.join(ROOT, 'static', 'photos');
const real = run({ photosPath: path.join(PHOTOS, 'commons.json'), catalogDir: path.join(ROOT, 'catalog') });

test('every shipped photo file is a clean JPEG of its listed size, with no metadata left in it', () => {
  const list = JSON.parse(fs.readFileSync(path.join(PHOTOS, 'commons.json'), 'utf8'));
  assert.ok(list.length >= 1);
  assert.deepEqual(fs.readdirSync(PHOTOS).filter((f) => f !== 'commons.json').sort(), list.map((e) => e.file).sort(), 'every file is listed and every listed file is there');
  for (const e of list) {
    const b = fs.readFileSync(path.join(PHOTOS, e.file));
    assert.deepEqual(jpegInfo(b), { width: e.width, height: e.height }, e.file);
    assert.doesNotMatch(b.toString('latin1'), /Exif|ns\.adobe\.com|ICC_PROFILE|Photoshop 3|<x:xmpmeta/, e.file);
    assert.ok(b.length <= 64 * 1024, `${e.file} is ${b.length} bytes`);
  }
});

test('the full catalog with its Commons photos builds for release, serves every photo from our host and keeps each page under 100 KB', () => {
  assert.deepEqual(real.res.errors, []);
  assert.deepEqual(real.res.warnings, []);
  const pages = Object.entries(real.files).filter(([f]) => f.endsWith('.html'));
  let imgs = 0;
  for (const [f, s] of pages) {
    assert.ok(Buffer.byteLength(s) < 100 * 1024, `${f} is ${Buffer.byteLength(s)} bytes`);
    for (const [t, src] of s.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"[^>]*>/g)) {
      imgs++;
      assert.match(src, /^\/photos\/[0-9A-Z]{10}\.jpg$/, `${f}: ${t}`);
      assert.ok(Buffer.isBuffer(real.files[src.slice(1)]), `${f}: ${src} is in the build`);
      assert.doesNotMatch(t, /srcset/);
    }
  }
  assert.ok(imgs > 0);
  const shipped = Object.keys(real.files).filter((f) => f.startsWith('photos/'));
  assert.deepEqual(shipped.sort(), JSON.parse(fs.readFileSync(path.join(PHOTOS, 'commons.json'), 'utf8')).map((e) => `photos/${e.file}`).sort());
});
