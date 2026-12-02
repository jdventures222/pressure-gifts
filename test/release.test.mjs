// The command line: --release refuses PENDING tags and a failed output audit, a bad catalog row fails the build
// before anything is written, and only a folder an earlier build marked is ever cleared.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, FIXTURES, CONFIG_PATH, tmpDir, writeConfig } from './helpers.mjs';
import { BUILD_MARKER } from '../build.mjs';

const dir = tmpDir();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'build.mjs'), ...args], { encoding: 'utf8' });
const PENDING = { default: 'PENDING', x: 'PENDING', reddit: 'PENDING' };
const REAL = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).tags;

test('--release fails while any tag is PENDING, and writes nothing', () => {
  const out = path.join(dir, 'pending-release');
  for (const tags of [PENDING, { ...REAL, reddit: 'PENDING' }]) {
    const r = run('--release', '--catalog', FIXTURES, '--config', writeConfig(dir, tags), '--out', out);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /must be a real tracking ID for --release/);
    assert.ok(!fs.existsSync(out));
  }
});

test('a normal build allows PENDING tags', () => {
  const out = path.join(dir, 'pending-normal');
  const r = run('--catalog', FIXTURES, '--config', writeConfig(dir, PENDING), '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes('?tag=PENDING'));
});

test('--release passes with the committed config and its valid-format tags', () => {
  const out = path.join(dir, 'release');
  const r = run('--release', '--catalog', FIXTURES, '--out', out);
  assert.equal(r.status, 0, r.stderr);
  const { tags } = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  for (const t of Object.values(tags)) assert.match(t, /^[a-z0-9]+-2[0-9]$/);
  assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes(`?tag=${tags.default}`));
  assert.ok(fs.readFileSync(path.join(out, 'assets/site.js'), 'utf8').includes(tags.reddit));
});

test('a planted bad row fails the build with its file and index named', () => {
  const cat = path.join(dir, 'bad-catalog');
  fs.mkdirSync(cat);
  const rows = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'kitchen.json'), 'utf8'));
  rows.push({ ...rows[0], asin: 'B0TEST0777', image: 'https://m.media-amazon.com/x.jpg' });
  fs.writeFileSync(path.join(cat, 'kitchen.json'), JSON.stringify(rows));
  const out = path.join(dir, 'bad-out');
  const r = run('--catalog', cat, '--out', out);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`kitchen\\.json\\[${rows.length - 1}\\] \\(B0TEST0777\\): key "image" is not allowed`));
  assert.ok(!fs.existsSync(out));
});

test('the build refuses to clear a folder that is not an earlier build, even one holding a sitemap', () => {
  for (const name of ['not-a-build', 'other-site']) {
    const out = path.join(dir, name);
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'keep.txt'), 'mine');
    if (name === 'other-site') fs.writeFileSync(path.join(out, 'sitemap.xml'), '<urlset/>');
    const r = run('--catalog', FIXTURES, '--out', out);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`holds no \\${BUILD_MARKER} from an earlier build; refusing to clear it`));
    assert.equal(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8'), 'mine');
  }
});

test('the build marks its folder and clears only a marked folder', () => {
  const out = path.join(dir, 'marked');
  assert.equal(run('--catalog', FIXTURES, '--out', out).status, 0);
  assert.ok(fs.existsSync(path.join(out, BUILD_MARKER)));
  fs.writeFileSync(path.join(out, 'stale.html'), 'old');
  const r = run('--catalog', FIXTURES, '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(out, 'stale.html')), 'a marked earlier build is cleared');
  assert.ok(fs.existsSync(path.join(out, BUILD_MARKER)));
});

test('a template that drops the footer sentence fails the --release audit and writes nothing', () => {
  const copy = path.join(dir, 'repo-copy');
  fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules|dist)$/.test(src) });
  const render = path.join(copy, 'src', 'render.mjs');
  const before = fs.readFileSync(render, 'utf8');
  fs.writeFileSync(render, before.replace("'As an Amazon Associate we earn from qualifying purchases.'", "'We may earn from purchases.'"));
  assert.notEqual(fs.readFileSync(render, 'utf8'), before, 'the planted break must land');
  const build = (...args) => spawnSync(process.execPath, [path.join(copy, 'build.mjs'), '--catalog', FIXTURES, ...args], { encoding: 'utf8' });
  const out = path.join(dir, 'copy-release');
  const r = build('--release', '--out', out);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /audit: index\.html: footer lacks the Amazon Associate sentence/);
  assert.ok(!fs.existsSync(out));
  const normal = build('--out', path.join(dir, 'copy-normal'));
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stderr, /warning: audit: index\.html: footer lacks/);
});
