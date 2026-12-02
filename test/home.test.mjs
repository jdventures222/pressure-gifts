// Home and shared components: share images, the favicon set and the head that points at them, and the lane tabs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildFixtures, walk, CONFIG_PATH } from './helpers.mjs';

const res = buildFixtures();
const { baseUrl } = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const files = walk(res.out).map((f) => path.relative(res.out, f));
const read = (f) => fs.readFileSync(path.join(res.out, f));
const pages = files.filter((f) => f.endsWith('.html')).map((f) => ({ f, s: read(f).toString('utf8') }));
const meta = (s, key) => s.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];
const pngSize = (f) => {
  const b = read(f);
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${f} is not a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

test('every page names a 1200 by 630 share image on baseUrl: its lane image, else the home image', () => {
  assert.ok(pages.length > 10);
  for (const { f, s } of pages) {
    const img = ['gift-exchange', 'toys', 'kitchen'].find((l) => f.startsWith(`${l}/`)) || 'home';
    assert.equal(meta(s, 'og:image'), `${baseUrl}/og/${img}.png`, f);
    assert.equal(meta(s, 'og:image:width'), '1200', f);
    assert.equal(meta(s, 'og:image:height'), '630', f);
    assert.ok(meta(s, 'og:image:alt'), f);
    assert.equal(meta(s, 'twitter:card'), 'summary_large_image', f);
  }
  for (const img of ['home', 'gift-exchange', 'toys', 'kitchen']) {
    assert.deepEqual(pngSize(`og/${img}.png`), [1200, 630], img);
    assert.ok(read(`og/${img}.png`).length < 300 * 1024, `${img}.png is over 300 KB`);
  }
});

test('favicon set at the site root: SVG mark, 32 px PNG and 180 px touch icon, linked from every page with a theme color', () => {
  assert.match(read('favicon.svg').toString('utf8'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32">/);
  assert.deepEqual(pngSize('favicon-32.png'), [32, 32]);
  assert.deepEqual(pngSize('apple-touch-icon.png'), [180, 180]);
  for (const { f, s } of pages) {
    assert.ok(s.includes('<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">'), f);
    assert.ok(s.includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml">'), f);
    assert.ok(s.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'), f);
    assert.match(meta(s, 'theme-color') || '', /^#[0-9A-F]{6}$/i, f);
  }
});

test('home lane tabs: one tab per lane panel, each controlling a panel on the page, the first one selected', () => {
  const home = read('index.html').toString('utf8');
  const tabs = [...home.matchAll(/<button type="button" class="tab" role="tab" id="tab-([a-z-]+)" aria-controls="lane-([a-z-]+)" aria-selected="(true|false)"/g)];
  const panels = [...home.matchAll(/<div class="lane" id="lane-([a-z-]+)" role="tabpanel" aria-labelledby="tab-([a-z-]+)">/g)];
  assert.ok(tabs.length >= 2, 'fewer than two tabs');
  assert.deepEqual(tabs.map((m) => m[2]), panels.map((m) => m[1]));
  for (const m of tabs) assert.equal(m[1], m[2]);
  assert.deepEqual(tabs.map((m) => m[3]), tabs.map((_, i) => String(i === 0)));
});
