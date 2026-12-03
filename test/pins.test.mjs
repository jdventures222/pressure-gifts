// Pinterest pins: the pool (static/pins/pins.json), the RSS feeds tools/pins/feeds.mjs writes from it, the Mac mini's
// daily job against a local bare repo, the Save to Pinterest link, the domain claim tag and IndexNow with a stub fetch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, CONFIG_PATH, tmpDir, walk } from './helpers.mjs';
import { build, validateConfig, auditFiles, FOOTER_SENTENCE } from '../build.mjs';
import { buildFeeds, writeFeeds } from '../tools/pins/feeds.mjs';
import { submit, readKey, sitemapUrls, ENDPOINT } from '../tools/indexnow.mjs';

const dir = tmpDir();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const { baseUrl } = config;
const pool = JSON.parse(fs.readFileSync(path.join(ROOT, 'static', 'pins', 'pins.json'), 'utf8'));
const START = '2026-12-04';
const LAST = pool.pins.reduce((m, p) => Math.max(m, p.day), 0);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const DASH = /[\u2012-\u2015\u2212]/;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

// The real catalog, built as it ships, then a copy with the start date set, as the live gh-pages will hold it.
const dist = path.join(dir, 'dist');
const res = build({ catalogDir: path.join(ROOT, 'catalog'), configPath: CONFIG_PATH, outDir: dist, photosPath: path.join(ROOT, 'static', 'photos', 'commons.json') });
const read = (f) => fs.readFileSync(path.join(dist, f), 'utf8');
const sitemap = new Set(sitemapUrls(read('sitemap.xml')));
const site = path.join(dir, 'site');
fs.cpSync(dist, site, { recursive: true });
fs.writeFileSync(path.join(site, 'pins', 'pins.json'), JSON.stringify({ ...pool, start: START }));
const feedsOn = (date) => { writeFeeds(site, date); return Object.fromEntries(fs.readdirSync(path.join(site, 'feeds')).map((f) => [f, fs.readFileSync(path.join(site, 'feeds', f), 'utf8')])); };
const items = (xml) => [...xml.matchAll(/<item>\n([\s\S]*?)<\/item>/g)].map(([, b]) => Object.fromEntries([...b.matchAll(/<([a-zA-Z]+)(?: [^>]*)?>([^<]*)<\/\1>|<(enclosure) ([^>]*)\/>/g)]
  .map((m) => (m[3] ? [m[3], Object.fromEntries([...m[4].matchAll(/(\w+)="([^"]*)"/g)].map((a) => [a[1], a[2]]))] : [m[1], m[2]]))));
const unxml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]);

test('the real catalog builds clean with the pins, with no audit finding', () => {
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings.filter((w) => w.startsWith('audit')), []);
});

test('pool: one pin per page, each on a real page with ?ch=pinterest, on one of the three boards, copy within limits', () => {
  assert.equal(pool.start, START, 'the start date lives in the repo, so every build and publish carries it');
  assert.deepEqual(Object.keys(pool.boards), ['Gift exchange ideas', 'Toy gift ideas', 'Kitchen gifts']);
  assert.equal(new Set(pool.pins.map((p) => p.id)).size, pool.pins.length);
  assert.equal(new Set(pool.pins.map((p) => p.link)).size, pool.pins.length, 'two pins share a link');
  for (const p of pool.pins) {
    assert.ok(Object.hasOwn(pool.boards, p.board), p.id);
    assert.ok(p.link.startsWith(`${baseUrl}/`) && p.link.endsWith('/?ch=pinterest'), p.id);
    assert.ok(sitemap.has(p.link.slice(0, -'?ch=pinterest'.length)), `${p.id}: ${p.link} is not in the sitemap`);
    assert.ok([...p.title].length <= 100, `${p.id} title is ${p.title.length}`);
    assert.ok([...p.description].length <= 500, `${p.id} description is ${p.description.length}`);
    assert.ok(p.description.endsWith(` ${FOOTER_SENTENCE}`), p.id);
    assert.ok(p.description.includes('Every pick links to its Amazon listing, where Amazon sets the price.'), p.id);
    for (const s of [p.title, p.description, ...p.groups]) {
      assert.ok(!DASH.test(s) && !s.includes('--'), `${p.id} has a dash: ${s}`);
      assert.ok(!EMOJI.test(s), `${p.id} has an emoji: ${s}`);
      assert.ok(!/!|\b(?:perfect|must[- ]have|best[- ]?sell\w*|top[- ]rated|curated|deals?|elevate)\b|#\s*1\b/i.test(s), `${p.id} makes a claim: ${s}`);
    }
    // The groups the image names are groups the page's cards carry.
    const page = read(`${new URL(p.link).pathname.slice(1)}index.html`);
    for (const g of p.groups) assert.ok(new RegExp(`<p class="eb k-[a-z]+">${g.replace(/^STEM$/, 'stem')}</p>`, 'i').test(page), `${p.id}: ${g} is not on the page`);
  }
});

test('schedule: at most 2 pins a day, no gap, toys age pages last', () => {
  const perDay = new Map();
  for (const p of pool.pins) perDay.set(p.day, (perDay.get(p.day) || 0) + 1);
  for (let d = 0; d <= LAST; d++) assert.ok(perDay.get(d) >= 1 && perDay.get(d) <= 2, `day ${d} has ${perDay.get(d) || 0}`);
  const firstAge = pool.pins.findIndex((p) => p.id.startsWith('toys-age-'));
  assert.ok(pool.pins.slice(firstAge).every((p) => p.id.startsWith('toys-age-')));
  assert.deepEqual(pool.pins.map((p) => p.day), [...pool.pins.map((p) => p.day)].sort((a, b) => a - b));
});

test('every pin image is a committed 1000 by 1500 PNG and ships in dist', () => {
  for (const p of pool.pins) {
    const f = `pins/${p.id}.png`;
    assert.ok(fs.existsSync(path.join(dist, f)), `${f} is not drawn yet (tools/pins/render-on-mini.sh)`);
    const b = fs.readFileSync(path.join(dist, f));
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', f);
    assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [1000, 1500], f);
  }
});

test('feeds: RSS 2.0, one per board, every released pin with its link, guid, date and image', () => {
  const feeds = feedsOn(addDays(START, LAST));
  assert.deepEqual(Object.keys(feeds).sort(), ['pinterest-gift-exchange.xml', 'pinterest-kitchen.xml', 'pinterest-toys.xml']);
  const seen = [];
  for (const [f, xml] of Object.entries(feeds)) {
    const lint = spawnSync('/usr/bin/xmllint', ['--noout', path.join(site, 'feeds', f)], { encoding: 'utf8' });
    if (!lint.error) assert.equal(lint.status, 0, lint.stderr);
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0">\n<channel>\n<title>[^<]+<\/title>\n<link>https:\/\/gifts\.pressure\.bar\/<\/link>\n<description>[^<]+<\/description>\n/);
    assert.ok(xml.endsWith('</channel>\n</rss>\n'));
    assert.ok(!DASH.test(xml) && !EMOJI.test(xml), f);
    for (const it of items(xml)) {
      const pin = pool.pins.find((p) => `pressure-gifts-pin-${p.id}` === it.guid);
      assert.ok(pin, it.guid);
      assert.equal(f, `${pool.boards[pin.board]}.xml`);
      assert.equal(unxml(it.title), pin.title);
      assert.equal(unxml(it.description), pin.description);
      assert.equal(it.link, pin.link);
      assert.ok(sitemap.has(it.link.replace('?ch=pinterest', '')), it.link);
      assert.match(it.pubDate, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Dec|Jan) 202[67] 08:00:00 GMT$/);
      const png = it.enclosure.url.replace(`${baseUrl}/`, '');
      assert.equal(it.enclosure.url, `${baseUrl}/pins/${pin.id}.png`);
      assert.equal(it.enclosure.type, 'image/png');
      assert.equal(Number(it.enclosure.length), fs.statSync(path.join(dist, png)).size);
      seen.push(pin.id);
    }
  }
  assert.deepEqual(seen.sort(), pool.pins.map((p) => p.id).sort());
});

test('feeds: same inputs give the same bytes, nothing is rewritten, and the released set only grows, by at most 2 a day', () => {
  const sizeOf = () => 1000; // the schedule, not the images: those have their own tests
  const started = { ...pool, start: START };
  let before = [];
  for (let d = -1; d <= LAST + 1; d++) {
    const date = addDays(START, d);
    const { released, feeds } = buildFeeds(started, date, sizeOf);
    assert.deepEqual(buildFeeds(started, date, sizeOf).feeds, feeds);
    assert.ok(before.every((id) => released.includes(id)), `${date} drops a pin`);
    assert.ok(released.length - before.length <= 2, `${date} adds ${released.length - before.length}`);
    before = released;
  }
  assert.equal(before.length, pool.pins.length);
  feedsOn(addDays(START, 1));
  assert.deepEqual(writeFeeds(site, addDays(START, 1)), []);
  assert.throws(() => buildFeeds({ ...pool, start: '' }, START, sizeOf), /no start date/);
  for (const start of ['2019-12-31', '2100-01-01', '9999-12-31']) assert.throws(() => buildFeeds({ ...pool, start }, START, sizeOf), /not from 2020 to 2099/, start);
});

test('feeds: a planted title with & and < is escaped, and a link off the site, without ?ch=pinterest or a control character is refused', () => {
  const pin = { ...pool.pins[0], title: 'Fish & chips <b>now</b> "here"' };
  const { feeds } = buildFeeds({ ...pool, start: START, pins: [pin] }, START, () => 10);
  const xml = feeds[`feeds/${pool.boards[pin.board]}.xml`];
  assert.ok(xml.includes('<title>Fish &amp; chips &lt;b&gt;now&lt;/b&gt; &quot;here&quot;</title>'));
  assert.ok(!xml.includes('<b>'));
  for (const link of ['https://evil.example/x/?ch=pinterest', 'https://gifts.pressure.bar.evil.example/x/?ch=pinterest', 'http://gifts.pressure.bar/finder/?ch=pinterest', 'https://evil.example@gifts.pressure.bar/x/?ch=pinterest', 'https://gifts.pressure.bar//evil.example/?ch=pinterest', `${baseUrl}/finder/`, `${baseUrl}/finder/?ch=x`]) {
    const other = { ...pool.pins[1], link };
    assert.throws(() => buildFeeds({ ...pool, start: START, pins: [pool.pins[0], other] }, START, () => 10), /link|site/, link);
  }
  for (const title of ['Gifts\u0000', 'Gifts\u001b[31m', 'Two\nlines', 'Del\u007f', 'Next\u0085line', 'Line\u2028sep', 'Flip\u202eped', 'Not xml\ufffe', 'Half \ud800 pair']) {
    assert.throws(() => buildFeeds({ ...pool, start: START, pins: [{ ...pool.pins[0], title }] }, START, () => 10), /control character/, JSON.stringify(title));
  }
});

// A small site of its own (2 pins a day, stub images), so these tests never wait on the drawn pins.
const tiny = (start, n = 10) => {
  const s = fs.mkdtempSync(path.join(dir, 'tiny-'));
  fs.mkdirSync(path.join(s, 'pins'));
  const pins = Array.from({ length: n }, (_, i) => ({ ...pool.pins[0], id: `p${i}`, day: Math.floor(i / 2), link: `${baseUrl}/p${i}/?ch=pinterest` }));
  for (const p of pins) fs.writeFileSync(path.join(s, 'pins', `${p.id}.png`), 'png');
  const setStart = (d) => fs.writeFileSync(path.join(s, 'pins', 'pins.json'), JSON.stringify({ ...pool, start: d, pins }));
  setStart(start);
  return { s, setStart };
};
const snapshot = (d) => (fs.existsSync(d) ? Object.fromEntries(fs.readdirSync(d).map((f) => [f, fs.readFileSync(path.join(d, f), 'utf8')])) : {});

test('feeds: every board is checked and capped, and the writer writes only plain files directly in <dir>/feeds/', () => {
  const started = { ...pool, start: START };
  for (const name of ['../../../.ssh/config/planted', 'pinterest-toys', 'Caps', '', 42]) {
    assert.throws(() => buildFeeds({ ...started, boards: { ...pool.boards, 'No pins': name } }, START, () => 10), /not a unique slug/, String(name));
  }
  assert.throws(() => buildFeeds({ ...started, boards: { ...pool.boards, 'Two\nlines': 'pinterest-two' } }, START, () => 10), /no usable name/);
  const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Board ${i}`, `feed-${i}`]));
  assert.throws(() => buildFeeds({ ...started, boards: eleven, pins: [] }, START, () => 10), /1 to 10 boards/);
  assert.throws(() => buildFeeds({ ...started, boards: {}, pins: [] }, START, () => 10), /1 to 10 boards/);
  assert.throws(() => buildFeeds({ ...started, boards: ['pinterest-toys'], pins: [] }, START, () => 10), /no boards/);

  // feeds/ planted as a link to another folder, then a feed file planted as a link to another file: refused, nothing written there.
  const outside = fs.mkdtempSync(path.join(dir, 'outside-'));
  const a = tiny(START);
  fs.symlinkSync(outside, path.join(a.s, 'feeds'));
  assert.throws(() => writeFeeds(a.s, START), /not a plain folder/);
  assert.deepEqual(fs.readdirSync(outside), []);
  const b = tiny(START);
  fs.mkdirSync(path.join(b.s, 'feeds'));
  const target = path.join(outside, 'config');
  fs.writeFileSync(target, 'keep');
  fs.symlinkSync(target, path.join(b.s, 'feeds', `${pool.boards[pool.pins[0].board]}.xml`));
  assert.throws(() => writeFeeds(b.s, START), /not a plain file/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(path.join(b.s, 'feeds')), [`${pool.boards[pool.pins[0].board]}.xml`]);
});

test('feeds: the job cap refuses a run that adds more than 2 pins a day, writes nothing then, and lets up to 7 missed days catch up', () => {
  const { s, setStart } = tiny(START);
  const feedsDir = path.join(s, 'feeds');
  const count = () => Object.values(snapshot(feedsDir)).join('').split('<item>').length - 1;
  assert.ok(writeFeeds(s, START, 2).length > 0);
  assert.equal(count(), 2);
  writeFeeds(s, addDays(START, 1), 2);
  assert.equal(count(), 4);
  // A start moved 5 days back would release all 10 at once: refused, the feeds stay as they were.
  setStart(addDays(START, -5));
  const before = snapshot(feedsDir);
  assert.throws(() => writeFeeds(s, addDays(START, 1), 2), /6 new pins for 2026-12-05, over the cap of 2/);
  assert.deepEqual(snapshot(feedsDir), before);
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'pins', 'feeds.mjs'), '--site', s, '--date', addDays(START, 1), '--max-new', '2'], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /over the cap of 2/);
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'tools', 'pins', 'feeds.mjs'), '--site', s, '--max-new', 'two'], { encoding: 'utf8' }).status, 2);
  // Back on the right start, 3 days after the newest pin in the feeds: up to 6 may come in one run.
  setStart(START);
  writeFeeds(s, addDays(START, 4), 2);
  assert.equal(count(), 10);
  // A publish (no cap) writes every released pin at once.
  fs.rmSync(feedsDir, { recursive: true });
  writeFeeds(s, addDays(START, 4));
  assert.equal(count(), 10);

  // Published the day before the start (feeds with no item), then the job misses the start day: it catches up from the day before.
  const late = tiny(START);
  writeFeeds(late.s, addDays(START, -1));
  assert.equal(Object.values(snapshot(path.join(late.s, 'feeds'))).join('').split('<item>').length - 1, 0);
  writeFeeds(late.s, addDays(START, 2), 2);
  assert.equal(Object.values(snapshot(path.join(late.s, 'feeds'))).join('').split('<item>').length - 1, 6);
  // A clock or gap of 30 days counts as 7: 38 new pins against a cap of 14.
  const long = tiny(START, 40);
  writeFeeds(long.s, START, 2);
  assert.throws(() => writeFeeds(long.s, addDays(START, 30), 2), /38 new pins for 2027-01-03, over the cap of 14 \(2 a day for 7 day\(s\)\); if the Mac mini was off for more than 7 days, run a publish to release the backlog$/);
});

test('Save to Pinterest: a plain link on every pin page and on no other page, outside the cards', () => {
  const pages = walk(dist).filter((f) => f.endsWith('.html')).map((f) => path.relative(dist, f));
  const pinPages = new Map(pool.pins.map((p) => [`${new URL(p.link).pathname.slice(1)}index.html`, p]));
  for (const f of pages) {
    const s = read(f);
    const links = [...s.matchAll(/<a href="(https:\/\/www\.pinterest\.com\/[^"]*)" target="_blank" rel="noopener">Save to Pinterest/g)];
    const p = pinPages.get(f);
    assert.equal(links.length, p ? 1 : 0, f);
    assert.ok(!/pinterest\.com\/js|pinit\.js|assets\.pinterest/.test(s), `${f} loads a Pinterest script`);
    if (!p) continue;
    const u = new URL(links[0][1].replace(/&amp;/g, '&'));
    assert.equal(u.origin + u.pathname, 'https://www.pinterest.com/pin/create/button/');
    assert.equal(u.searchParams.get('url'), p.link);
    assert.equal(u.searchParams.get('media'), `${baseUrl}/pins/${p.id}.png`);
    assert.equal(u.searchParams.get('description'), p.description);
    assert.ok(s.indexOf('Save to Pinterest') > s.lastIndexOf('class="card"'), `${f}: the link sits in a card`);
  }
  // The audit lets through only a save link that names our own page and pin image.
  const page = (href) => ({ 'x/index.html': `<!doctype html><body><a href="${href}" target="_blank" rel="noopener">Save</a></body>` });
  const ours = `https://www.pinterest.com/pin/create/button/?url=${encodeURIComponent(`${baseUrl}/finder/?ch=pinterest`)}&amp;media=${encodeURIComponent(`${baseUrl}/pins/finder.png`)}&amp;description=x`;
  assert.deepEqual(auditFiles(page(ours), config).filter((e) => /pinterest|outbound/i.test(e)), []);
  assert.ok(auditFiles(page(ours.replace(encodeURIComponent(baseUrl), encodeURIComponent('https://evil.example'))), config).some((e) => /outbound link/.test(e)));
});

test('the Pinterest claim tag is on the home page only when set, and only a 32-hex code is accepted', () => {
  const tag = /<meta name="p:domain_verify" content="([^"]*)">/;
  assert.match(config.pinterestDomainVerify, /^[0-9a-f]{32}$/);
  const withTag = walk(dist).filter((f) => f.endsWith('.html') && tag.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(dist, f));
  assert.deepEqual(withTag, ['index.html']);
  assert.equal(read('index.html').match(tag)[1], config.pinterestDomainVerify);
  const cfg = path.join(dir, 'no-claim.json');
  fs.writeFileSync(cfg, JSON.stringify({ ...config, pinterestDomainVerify: '' }));
  const out = path.join(dir, 'no-claim');
  assert.deepEqual(build({ catalogDir: path.join(ROOT, 'catalog'), configPath: cfg, outDir: out }).errors, []);
  assert.ok(walk(out).filter((f) => f.endsWith('.html')).every((f) => !fs.readFileSync(f, 'utf8').includes('p:domain_verify')));
  for (const bad of ['"><script>', 'abc', 42]) assert.ok(validateConfig({ ...config, pinterestDomainVerify: bad }).some((e) => /pinterestDomainVerify/.test(e)), String(bad));
});

test('IndexNow: the key file ships at the site root, and the request is the documented JSON POST (stub fetch)', async () => {
  const key = readKey();
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(read(`${key}.txt`), key);
  const calls = [];
  const fetchFn = async (url, init) => { calls.push([url, init]); return { status: 202 }; };
  const urls = [...sitemap];
  assert.equal(await submit({ baseUrl, key, urls, fetchFn }), 202);
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(init.body), { host: 'gifts.pressure.bar', key, keyLocation: `${baseUrl}/${key}.txt`, urlList: urls });
  await assert.rejects(submit({ baseUrl, key, urls: ['https://evil.example/'], fetchFn }), /not on/);
  await assert.rejects(submit({ baseUrl, key, urls: [], fetchFn }), /no URLs/);
  assert.equal(calls.length, 1);
});

test('the Mac mini job against a local bare repo: two days push as jdventures222, a third run pushes nothing', () => {
  const bare = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '--bare', bare]);
  fs.cpSync(site, seed, { recursive: true });
  fs.rmSync(path.join(seed, 'feeds'), { recursive: true, force: true });
  git(seed, 'init', '-q');
  git(seed, 'add', '-A');
  git(seed, '-c', 'user.name=deploy', '-c', 'user.email=deploy@example.invalid', 'commit', '-qm', 'Deploy');
  git(seed, 'push', '-q', bare, 'HEAD:refs/heads/gh-pages', 'HEAD:refs/heads/main');
  const main = git(bare, 'rev-parse', 'main');
  const home = path.join(dir, 'job');
  const run = (date, ...args) => spawnSync('/bin/bash', [path.join(ROOT, 'tools', 'pins', 'daily.sh'), ...args],
    { encoding: 'utf8', env: { ...process.env, PINS_REMOTE: bare, PINS_HOME: home, PINS_DATE: date } });
  const tips = [];
  for (const [date, ...args] of [[START, '--dry-run'], [START], [addDays(START, 1)], [addDays(START, 1)]]) {
    const r = run(date, ...args);
    assert.equal(r.status, 0, r.stderr);
    tips.push(git(bare, 'rev-parse', 'gh-pages'));
  }
  assert.equal(tips[0], main, 'the dry run pushed');
  assert.notEqual(tips[1], tips[0]);
  assert.notEqual(tips[2], tips[1]);
  assert.equal(tips[3], tips[2], 'a run with no change pushed');
  assert.deepEqual(git(bare, 'log', '--format=%an <%ae>|%cn <%ce>|%s', `${main}..gh-pages`).split('\n'), [addDays(START, 1), START].map((d) =>
    `jdventures222 <264902396+jdventures222@users.noreply.github.com>|jdventures222 <264902396+jdventures222@users.noreply.github.com>|Pinterest feeds for ${d}`));
  assert.equal(git(bare, 'rev-parse', 'main'), main);
  assert.equal(git(bare, 'tag'), '');
  assert.deepEqual(git(bare, 'show', '--name-only', '--format=', 'gh-pages~1').split('\n'), ['feeds/pinterest-gift-exchange.xml', 'feeds/pinterest-kitchen.xml', 'feeds/pinterest-toys.xml']);
  const log = fs.readFileSync(path.join(home, 'pins.log'), 'utf8').trim().split('\n');
  assert.equal(log.length, 4);
  assert.match(log[0], /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}:\d{2} [AP]M PT dry-run: would push 3 feed file\(s\) for 2026-12-04 onto [0-9a-f]+$/);
  assert.match(log[1], / PT pushed [0-9a-f]+ onto [0-9a-f]+: 3 feed file\(s\) for 2026-12-04$/);
  assert.match(log[3], / PT no change: feeds for 2026-12-05 already on [0-9a-f]+$/);
  // A day whose pin has no image refuses, logs an error and pushes nothing.
  fs.rmSync(path.join(seed, 'pins', `${pool.pins.find((p) => p.day === 2).id}.png`));
  git(seed, '-c', 'user.name=deploy', '-c', 'user.email=deploy@example.invalid', 'commit', '-qam', 'Deploy without an image');
  git(seed, 'push', '-q', '--force', bare, 'HEAD:refs/heads/gh-pages');
  const tip = git(bare, 'rev-parse', 'gh-pages');
  assert.notEqual(run(addDays(START, 2)).status, 0);
  assert.equal(git(bare, 'rev-parse', 'gh-pages'), tip);
  assert.match(fs.readFileSync(path.join(home, 'pins.log'), 'utf8').trim().split('\n').at(-1), / PT error: exit 1 at line \d+$/);
  // On a GitHub remote with no deploy key, it refuses before any connection (ssh would offer the user's own keys).
  const keyless = path.join(dir, 'keyless');
  const r = spawnSync('/bin/bash', [path.join(ROOT, 'tools', 'pins', 'daily.sh')],
    { encoding: 'utf8', env: { ...process.env, HOME: keyless, PINS_REMOTE: 'git@invalid.invalid:x/y.git', PINS_HOME: path.join(keyless, 'job'), PINS_DATE: START } });
  assert.equal(r.status, 1);
  assert.match(fs.readFileSync(path.join(keyless, 'job', 'pins.log'), 'utf8'), / PT error: no deploy key at .*\/\.ssh\/pressure_gifts_deploy\n$/);
  assert.ok(!fs.existsSync(path.join(keyless, 'job', 'repo')));
});

test('the Mac mini job trusts only GitHub\'s published host keys, never updates them, and drops a stalled connection', () => {
  const daily = path.join(ROOT, 'tools', 'pins', 'daily.sh');
  const r = spawnSync('/bin/bash', ['-c', 'KEY=/k; HERE=/h; eval "$(grep "^export GIT_SSH_COMMAND=" "$1")"; sh -c "$GIT_SSH_COMMAND -G github.com"', '_', daily], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const opts = new Set(r.stdout.split('\n'));
  assert.deepEqual(r.stdout.split('\n').filter((l) => l.startsWith('identityfile ')), ['identityfile /k'], 'a missing key must not fall back to ~/.ssh/id_*');
  for (const o of ['userknownhostsfile /h/known_hosts', 'globalknownhostsfile /dev/null', 'updatehostkeys false', 'stricthostkeychecking true',
    'serveraliveinterval 15', 'serveralivecountmax 4', 'connecttimeout 30', 'batchmode yes', 'identitiesonly yes', 'identityagent none']) assert.ok(opts.has(o), o);
  const known = path.join(ROOT, 'tools', 'pins', 'known_hosts');
  assert.ok(fs.readFileSync(known, 'utf8').trim().split('\n').every((l) => l.startsWith('github.com ')));
  const fp = spawnSync('ssh-keygen', ['-lf', known], { encoding: 'utf8' });
  assert.equal(fp.status, 0, fp.stderr);
  // GitHub's published fingerprints: docs.github.com, "GitHub's SSH key fingerprints".
  assert.deepEqual(fp.stdout.trim().split('\n').map((l) => l.split(' ')[1]).sort(), [
    'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU', 'SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM', 'SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s']);
});
