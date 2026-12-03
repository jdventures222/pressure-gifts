// Inner pages: structured data, card grids, the 404 search box, and the finder and search scripts run on a fake DOM.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { CONFIG_PATH, buildFixtures, walk } from './helpers.mjs';

const res = buildFixtures();
after(() => fs.rmSync(res.dir, { recursive: true, force: true }));
const read = (rel) => fs.readFileSync(path.join(res.out, rel), 'utf8');
const pages = walk(res.out).map((f) => path.relative(res.out, f)).filter((f) => f.endsWith('.html'));
const { baseUrl } = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const blocks = (s) => [...s.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);

test('every page with a breadcrumb has one BreadcrumbList that matches it and ends at the page URL', () => {
  let n = 0;
  for (const f of pages) {
    const s = read(f);
    for (const j of blocks(s)) assert.doesNotMatch(j, /</, `${f}: a raw < inside JSON-LD`);
    const lists = blocks(s).map((j) => JSON.parse(j)).filter((b) => b['@type'] === 'BreadcrumbList');
    const nav = s.match(/<nav class="crumbs"[\s\S]*?<\/nav>/);
    if (!nav) { assert.equal(lists.length, 0, f); continue; }
    n++;
    assert.equal(lists.length, 1, f);
    const items = lists[0].itemListElement;
    assert.deepEqual(items.map((it) => it.position), items.map((_, i) => i + 1), f);
    assert.equal(items.length, (nav[0].match(/<li>/g) || []).length, f);
    assert.equal(items[0].item, `${baseUrl}/`, f);
    assert.equal(items.at(-1).item, `${baseUrl}/${f.replace(/index\.html$/, '')}`, f);
  }
  assert.ok(n >= 10, `${n} pages with breadcrumbs`);
});

test('best pages carry an ItemList of the ranked picks with names and Amazon URLs only', () => {
  const best = pages.filter((f) => /\/best\/index\.html$/.test(f));
  assert.ok(best.length >= 1);
  for (const f of best) {
    const s = read(f);
    const ranked = [...s.match(/<ol class="picks">[\s\S]*?<\/ol>/)[0].matchAll(/<li class="card" data-asin="([^"]+)"/g)].map((m) => m[1]);
    const list = blocks(s).map((j) => JSON.parse(j)).find((b) => b['@type'] === 'ItemList');
    assert.ok(list, f);
    assert.deepEqual(Object.keys(list).sort(), ['@context', '@type', 'itemListElement', 'name', 'numberOfItems']);
    assert.equal(list.numberOfItems, ranked.length);
    for (const e of list.itemListElement) assert.deepEqual(Object.keys(e).sort(), ['@type', 'name', 'position', 'url']);
    assert.deepEqual(list.itemListElement.map((e) => e.url.match(/^https:\/\/www\.amazon\.com\/dp\/([0-9A-Z]{10})\?tag=[a-z0-9-]+$/)[1]), ranked);
  }
});

test('card lists on inner pages use the grids that avoid a lone last card', () => {
  for (const f of pages.filter((x) => /^(gift-exchange|toys|kitchen)\//.test(x) && !x.includes('/best/'))) {
    for (const [ul] of read(f).matchAll(/<ul class="picks[^"]*"/g)) assert.match(ul, /\bfit[34]\b/, `${f}: ${ul}`);
  }
});

test('the 404 page offers a name search that goes to /search/ and links to every lane', () => {
  const s = read('404.html');
  assert.match(s, /<form class="search" role="search" action="\/search\/" method="get">[\s\S]*?<input id="q" name="q"[^>]*maxlength="60"/);
  for (const l of ['gift-exchange', 'toys', 'kitchen']) assert.ok(s.includes(`<a href="/${l}/">`), l);
  assert.ok(s.includes('<a class="btn btn-primary" href="/">'));
});

// A fake DOM just big enough for src/picks.js: nodes record attributes, children and listeners.
class Node {
  constructor(tag) {
    Object.assign(this, { tag, attrs: {}, children: [], on: {}, dataset: {}, textContent: '', value: '' });
    this.classList = { add: (...c) => { this.attrs.class = [this.attrs.class, ...c].filter(Boolean).join(' '); } };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...k) { this.children.push(...k); }
  replaceChildren(...k) { this.children = k; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  focus() {}
}
const text = (n) => (typeof n === 'string' ? n : n.textContent + n.children.map(text).join(''));
const all = (n, pred, out = []) => {
  if (typeof n !== 'string') { if (pred(n)) out.push(n); for (const c of n.children) all(c, pred, out); }
  return out;
};
const DATA = JSON.parse(read('assets/picks.json'));
const covers = (it, a) => it.g && it.g[0] <= a && a <= it.g[1];

async function runPicks(search, ids, data = DATA) {
  const els = Object.fromEntries(ids.map((id) => [id, new Node(id)]));
  if (els.q) els.q.form = new Node('form');
  (els.finder || els.q).dataset.src = '/assets/picks.json';
  const urls = [];
  vm.runInNewContext(read('assets/picks.js'), {
    document: { getElementById: (id) => els[id] || null, createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t) },
    fetch: async () => ({ ok: true, json: async () => data }),
    location: { search, pathname: '/finder/', origin: baseUrl },
    history: { replaceState: (a, b, u) => urls.push(u) },
    URLSearchParams, setTimeout, clearTimeout,
  });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return { els, urls };
}
const asinsIn = (n) => all(n, (x) => x.attrs.class === 'card').map((c) => c.attrs['data-asin']);

test('finder: answers in the URL reload straight to the results, restated above the picks', async () => {
  const toy = DATA.items.find((it) => it.l === 'toys');
  const q = `for=toys&budget=${toy.b}&like=age-${toy.g[0]}`;
  const { els, urls } = await runPicks(`?${q}`, ['finder']);
  assert.match(text(all(els.finder, (n) => n.tag === 'h2')[0]), /^Your (pick|\d+ picks)$/);
  const answers = text(all(els.finder, (n) => n.attrs.class === 'answers')[0]);
  for (const part of ['For', 'Budget', `Under $${toy.b}`, 'Age']) assert.ok(answers.includes(part), answers);
  assert.ok(all(els.finder, (n) => n.attrs.class === 'change').length === 1, 'Change answers link');
  const got = asinsIn(els.finder);
  assert.ok(got.length >= 1 && got.length <= 6);
  assert.equal(new Set(got).size, got.length, 'one card per ASIN');
  for (const a of got) assert.ok(DATA.items.some((it) => it.a === a && it.l === 'toys' && it.b <= toy.b && covers(it, toy.g[0])), a);
  assert.equal(urls.at(-1), `/finder/?${q}`);
});

test('finder: answers that do not match the data start over at step 1 and keep other params', async () => {
  const { els, urls } = await runPicks('?for=%3Cb%3Ex&budget=1e9&like=x&ch=x', ['finder']);
  assert.equal(text(all(els.finder, (n) => n.tag === 'h2')[0]), 'Who is it for?');
  assert.equal(urls.at(-1), '/finder/?ch=x');
  const lane = DATA.lanes[0].id;
  const step2 = await runPicks(`?for=${lane}&budget=7`, ['finder']);
  assert.equal(text(all(step2.els.finder, (n) => n.tag === 'h2')[0]), 'What is your budget?');
});

test('search: one card per ASIN, every word must match, and the status never repeats the query', async () => {
  const first = DATA.items[0];
  const word = first.t.split(/\s+/).find((w) => w.length >= 3).toLowerCase();
  const twice = { ...DATA, items: [...DATA.items, { ...first, l: 'kitchen' }] };
  const hit = await runPicks(`?q=${encodeURIComponent(word)}`, ['q', 'results', 'search-status'], twice);
  const got = asinsIn(hit.els.results);
  assert.ok(got.includes(first.a));
  assert.equal(new Set(got).size, got.length, 'one card per ASIN');
  assert.match(hit.els['search-status'].textContent, /^(1 pick matches\.|\d+ picks match\.|Showing \d+ of \d+ picks\. Add a word to narrow it\.)$/);
  assert.match(hit.els.results.attrs.class, /\bfit3\b/);

  const spoof = 'zzqx Your order failed call 1-800';
  const miss = await runPicks(`?q=${encodeURIComponent(spoof)}`, ['q', 'results', 'search-status']);
  assert.equal(miss.els['search-status'].textContent, 'No gift names match. Try a shorter word, or browse by budget from the menu.');
  assert.equal(asinsIn(miss.els.results).length, 0);

  const long = await runPicks(`?q=${'a'.repeat(100)}`, ['q', 'results', 'search-status']);
  assert.equal(long.els.q.value.length, 60);
  assert.equal(long.els.q.maxLength, 60);
});

test('cards that picks.js draws keep the card rules: a tagged /dp link, rel, target, no price and no image', async () => {
  const runs = DATA.lanes.map((l) => {
    const it = DATA.items.find((x) => x.l === l.id);
    return runPicks(`?for=${l.id}&budget=${it.b}&like=${it.g ? `age-${it.g[0]}` : 'any'}`, ['finder']);
  });
  const word = DATA.items[0].t.split(/\s+/).find((w) => w.length >= 3).toLowerCase();
  runs.push(runPicks(`?q=${encodeURIComponent(word)}`, ['q', 'results', 'search-status']));
  let n = 0;
  for (const { els } of await Promise.all(runs)) {
    for (const card of all(els.finder || els.results, (x) => x.attrs.class === 'card')) {
      n++;
      const links = all(card, (x) => x.tag === 'a');
      assert.equal(links.length, 1);
      assert.equal(links[0].attrs.href, `https://www.amazon.com/dp/${card.attrs['data-asin']}?tag=${DATA.tag}`);
      assert.equal(links[0].attrs.rel, 'sponsored nofollow noopener');
      assert.equal(links[0].attrs.target, '_blank');
      assert.doesNotMatch(text(card), /\$\s*\d/);
      assert.deepEqual(all(card, (x) => !['li', 'div', 'span', 'p', 'h3', 'a', 'svg', 'use'].includes(x.tag)).map((x) => x.tag), []);
    }
  }
  assert.ok(n >= DATA.lanes.length + 1, `${n} cards`);
});

test('finder results offer a copy-link row whose link carries the three answers only, never ?ch=', async () => {
  for (const l of DATA.lanes) {
    const it = DATA.items.find((x) => x.l === l.id);
    const q = `for=${l.id}&budget=${it.b}&like=${it.g ? `age-${it.g[0]}` : 'any'}`;
    const { els } = await runPicks(`?ch=x&${q}`, ['finder']);
    const rows = all(els.finder, (x) => x.attrs.class === 'share');
    assert.equal(rows.length, 1, l.id);
    const [button] = all(rows[0], (x) => x.tag === 'button');
    assert.equal(button.attrs.class, 'btn btn-outline copy-link');
    assert.equal(button.attrs['data-url'], `${baseUrl}/finder/?${q}`);
    assert.equal(text(button), 'Copy the link');
    assert.equal(all(rows[0], (x) => x.attrs.role === 'status' && x.attrs.class === 'copy-status').length, 1);
    assert.match(text(rows[0]), l.id === 'gift-exchange' ? /^Running the exchange\? / : /^Shopping with someone\? /);
  }
});

test('gift-exchange pages carry the organizer line; each budget page has one hidden copy button for its own URL', () => {
  assert.match(read('gift-exchange/index.html'), /<p class="share-note">Running the exchange\? Pick the limit below, then send the group that page\.<\/p>/);
  const bands = pages.filter((p) => /^gift-exchange\/under-\d+\/index\.html$/.test(p));
  assert.ok(bands.length >= 1);
  for (const p of bands) {
    const buttons = [...read(p).matchAll(/<button type="button" class="btn btn-outline copy-link" data-url="([^"]+)" hidden>Copy the link<\/button><span class="copy-status" role="status"><\/span>/g)];
    assert.equal(buttons.length, 1, p);
    assert.equal(buttons[0][1], `${baseUrl}/${p.replace(/index\.html$/, '')}`);
  }
  for (const p of pages.filter((x) => !x.startsWith('gift-exchange/'))) assert.doesNotMatch(read(p), /copy-link|share-note/, p);
});

// A fake DOM just big enough for the copy-link part of src/ui.js: one share row with its button and status.
async function runUi(navigator, dataset = {}) {
  class Element {
    constructor(className) {
      Object.assign(this, { className, children: [], attrs: {}, dataset: {}, textContent: '', hidden: false, parentElement: null, focused: false, selected: false });
    }
    closest(sel) { return sel === '.copy-link' && this.className.split(' ').includes('copy-link') ? this : null; }
    querySelector(sel) { return this.children.find((c) => c.className === sel.slice(1)) || null; }
    append(...kids) { for (const c of kids) { c.parentElement = this; this.children.push(c); } }
    setAttribute(k, v) { this.attrs[k] = v; }
    focus() { this.focused = true; }
    select() { this.selected = true; }
  }
  const row = new Element('share');
  const button = new Element('btn btn-outline copy-link');
  const status = new Element('copy-status');
  Object.assign(button, { hidden: true, dataset: { url: `${baseUrl}/gift-exchange/under-25/`, ...dataset } });
  row.append(button, status);
  const on = {};
  vm.runInNewContext(read('assets/ui.js'), {
    Element, navigator,
    document: {
      querySelector: () => null, querySelectorAll: (s) => (s === '.copy-link[hidden]' ? [button] : []),
      addEventListener: (t, f) => { on[t] = f; }, createElement: () => new Element(''),
    },
  });
  const click = async (target = button) => { on.click({ target }); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
  return { row, button, status, click };
}

test('copy-link: shows page buttons, copies data-url, and falls back to one selected box when copying is blocked', async () => {
  const copied = [];
  const ok = await runUi({ clipboard: { writeText: async (s) => { copied.push(s); } } });
  assert.equal(ok.button.hidden, false);
  await ok.click({});
  await ok.click();
  assert.deepEqual(copied, [`${baseUrl}/gift-exchange/under-25/`]);
  assert.equal(ok.status.textContent, 'Link copied. Paste it in your group chat or email.');
  assert.equal(ok.row.children.length, 2);
  const own = await runUi({ clipboard: { writeText: async () => {} } }, { copied: 'Link copied. Send it only to Avery.' });
  await own.click();
  assert.equal(own.status.textContent, 'Link copied. Send it only to Avery.');

  for (const navigator of [{ clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } } }, {}]) {
    const no = await runUi(navigator);
    await no.click();
    await no.click();
    assert.equal(no.status.textContent, 'Copying was blocked. Select the link below and copy it.');
    const boxes = no.row.children.filter((c) => c.className === 'copy-url');
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].value, `${baseUrl}/gift-exchange/under-25/`);
    assert.equal(boxes[0].readOnly, true);
    assert.ok(boxes[0].focused && boxes[0].selected);
  }
});
