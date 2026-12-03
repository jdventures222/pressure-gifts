#!/usr/bin/env node
// Writes one RSS 2.0 feed per Pinterest board from the pin pool, holding every pin released on or before a date, for
// Pinterest's RSS auto-publish. A pin's release date is the pool's start date plus its day. No dependencies.
// Usage: node feeds.mjs --site <dir> [--date YYYY-MM-DD] [--max-new N]
//   <dir> is a built site or a gh-pages checkout: it reads <dir>/pins/pins.json and <dir>/pins/<id>.png and writes
//   <dir>/feeds/<board feed>.xml, touching only a file whose bytes change. --date defaults to today in Los Angeles.
//   --max-new (the Mac mini job's cap) refuses a run that adds more than N pins per day since the newest pin already in
//   the feeds (the day before the start when they hold none), counting at most 7 days, so a wrong start, day or clock
//   cannot release the pool at once while a missed week still catches up; a publish leaves it off.
// Prints the feeds it changed, one per line; prints nothing when none did. Same inputs give byte-identical feeds.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const SITE = 'https://gifts.pressure.bar';
const MAX_BOARDS = 10;
const MAX_CATCHUP_DAYS = 7;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufffe\uffff]/;
const badText = (s) => CONTROL.test(s) || !s.isWellFormed();
const GUID_RE = /<guid\b[^<>]*>([^<]*)<\/guid>/g;
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const tz = 'America/Los_Angeles';

export const todayPacific = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);

// Midnight in Los Angeles on a YYYY-MM-DD date, as an RFC 822 date in GMT ("Fri, 04 Dec 2026 08:00:00 GMT").
function pubDate(ymd) {
  const guess = Date.parse(`${ymd}T08:00:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(guess));
  return new Date(guess - hour * 3600 * 1000).toUTCString();
}

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Returns { feeds: { 'feeds/<name>.xml': text }, released: [pin ids] }, or throws on a pool the feeds cannot trust.
// sizeOf(id) gives the byte length of pins/<id>.png, or null when it is missing.
export function buildFeeds(pool, date, sizeOf) {
  if (!DATE_RE.test(pool?.start ?? '') || addDays(pool.start, 0) !== pool.start) throw new Error('pins.json has no start date (YYYY-MM-DD); set it once at publish');
  if (pool.start < '2020-01-01' || pool.start > '2099-12-31') throw new Error(`pins.json start ${pool.start} is not from 2020 to 2099`);
  if (!DATE_RE.test(date) || addDays(date, 0) !== date) throw new Error(`date ${JSON.stringify(date)} is not YYYY-MM-DD`);
  const boards = pool.boards;
  if (!boards || typeof boards !== 'object' || Array.isArray(boards)) throw new Error('pins.json has no boards');
  const names = Object.values(boards);
  if (!names.length || names.length > MAX_BOARDS) throw new Error(`pins.json must name 1 to ${MAX_BOARDS} boards`);
  for (const [board, name] of Object.entries(boards)) {
    if (!board.trim() || badText(board)) throw new Error(`board ${JSON.stringify(board)} has no usable name`);
    if (typeof name !== 'string' || !ID_RE.test(name) || names.indexOf(name) !== names.lastIndexOf(name)) throw new Error(`board ${JSON.stringify(board)}: feed ${JSON.stringify(name)} is not a unique slug`);
  }
  const feeds = Object.fromEntries(Object.values(boards).map((name) => [name, []]));
  const released = [];
  const ids = new Set();
  for (const pin of pool.pins || []) {
    const { id, day, board, link, title, description } = pin;
    if (!ID_RE.test(id ?? '') || ids.has(id)) throw new Error(`pin id ${JSON.stringify(id)} is not a unique slug`);
    ids.add(id);
    if (!Number.isInteger(day) || day < 0) throw new Error(`${id}: day must be a whole number from 0`);
    if (!Object.hasOwn(boards, board ?? '')) throw new Error(`${id}: board ${JSON.stringify(board)} has no feed`);
    let url;
    try { url = new URL(link); } catch { throw new Error(`${id}: link is not a URL`); }
    if (url.origin !== SITE || url.username || url.password || url.pathname.startsWith('//')) throw new Error(`${id}: link is not on ${SITE}`);
    if (url.search !== '?ch=pinterest' || url.hash || url.href !== link) throw new Error(`${id}: link must end in ?ch=pinterest and be written in full`);
    if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' || !description.trim()) throw new Error(`${id}: title and description are required`);
    if (badText(title) || badText(description)) throw new Error(`${id}: title or description has a control character`);
    const release = addDays(pool.start, day);
    if (release > date) continue;
    const length = sizeOf(id);
    if (!Number.isInteger(length) || length <= 0) throw new Error(`${id}: pins/${id}.png is missing`);
    released.push(id);
    feeds[boards[board]].push({ day, pin, url, release, length });
  }
  const out = {};
  for (const [board, name] of Object.entries(boards)) {
    const items = feeds[name].sort((a, b) => a.day - b.day).map(({ pin, url, release, length }) => `<item>
<title>${xml(pin.title)}</title>
<link>${xml(url.href)}</link>
<description>${xml(pin.description)}</description>
<guid isPermaLink="false">${xml(`pressure-gifts-pin-${pin.id}`)}</guid>
<pubDate>${pubDate(release)}</pubDate>
<enclosure url="${xml(`${SITE}/pins/${pin.id}.png`)}" length="${length}" type="image/png"/>
</item>
`).join('');
    out[`feeds/${name}.xml`] = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>${xml(`Pressure Gifts: ${board}`)}</title>
<link>${xml(`${SITE}/`)}</link>
<description>${xml(`${board} from Pressure Gifts.`)}</description>
<language>en-us</language>
${items}</channel>
</rss>
`;
  }
  return { feeds: out, released };
}

const lstat = (file) => { try { return fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

// Writes the feeds under dir, only as plain files directly in <dir>/feeds/, and returns the feed paths whose bytes
// changed. Checks every feed before writing any, so a refusal writes nothing.
export function writeFeeds(dir, date = todayPacific(), maxNew = Infinity) {
  const root = fs.realpathSync(dir);
  const feedsDir = path.join(root, 'feeds');
  const pool = JSON.parse(fs.readFileSync(path.join(root, 'pins', 'pins.json'), 'utf8'));
  const sizeOf = (id) => { try { return fs.statSync(path.join(root, 'pins', `${id}.png`)).size; } catch { return null; } };
  const { feeds } = buildFeeds(pool, date, sizeOf);
  const folder = lstat(feedsDir);
  if (folder && !folder.isDirectory()) throw new Error('feeds is not a plain folder');
  const writes = [];
  const had = new Set();
  const now = new Set();
  let newest = null;
  for (const [rel, text] of Object.entries(feeds)) {
    const file = path.resolve(root, rel);
    if (path.dirname(file) !== feedsDir || path.extname(file) !== '.xml') throw new Error(`${rel} is not a feed in feeds/`);
    const st = lstat(file);
    if (st && !st.isFile()) throw new Error(`${rel} is not a plain file`);
    const old = st ? fs.readFileSync(file, 'utf8') : '';
    for (const [, guid] of old.matchAll(GUID_RE)) had.add(guid);
    for (const [, d] of old.matchAll(/<pubDate>([^<]*)<\/pubDate>/g)) {
      const ms = Date.parse(d);
      if (Number.isFinite(ms) && (newest === null || todayPacific(new Date(ms)) > newest)) newest = todayPacific(new Date(ms));
    }
    for (const [, guid] of text.matchAll(GUID_RE)) now.add(guid);
    if (old !== text) writes.push([rel, file, text]);
  }
  const added = [...now].filter((guid) => !had.has(guid)).length;
  const since = newest ?? addDays(pool.start, -1);
  const days = Math.min(MAX_CATCHUP_DAYS, Math.max(1, Math.round((Date.parse(date) - Date.parse(since)) / DAY_MS)));
  if (added > maxNew * days) throw new Error(`${added} new pins for ${date}, over the cap of ${maxNew * days} (${maxNew} a day for ${days} day(s)); if the Mac mini was off for more than ${MAX_CATCHUP_DAYS} days, run a publish to release the backlog`);
  if (writes.length && !folder) fs.mkdirSync(feedsDir);
  for (const [, file, text] of writes) fs.writeFileSync(file, text);
  return writes.map(([rel]) => rel);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { site: { type: 'string' }, date: { type: 'string' }, 'max-new': { type: 'string' } } });
  const maxNew = values['max-new'];
  if (!values.site || (maxNew !== undefined && !/^\d+$/.test(maxNew))) {
    console.error('usage: node feeds.mjs --site <dir> [--date YYYY-MM-DD] [--max-new N]');
    process.exit(2);
  }
  try {
    for (const rel of writeFeeds(path.resolve(values.site), values.date ?? todayPacific(), maxNew === undefined ? Infinity : Number(maxNew))) console.log(rel);
  } catch (e) {
    console.error(`feeds: ${e.message}`);
    process.exit(1);
  }
}
