#!/usr/bin/env node
// Builds the static gift-finder site: reads site.config.json and every catalog/*.json, validates them
// against Amazon's rules (no stored prices or images, plain /dp/ links), and writes HTML, CSS and JS to dist/.
// Usage: node build.mjs [--catalog <dir>] [--config <file>] [--out <dir>] [--release] [--images <file>] [--photos <file>]
// --photos takes the Wikimedia Commons photo manifest (default static/photos/commons.json); those photos are hosted
// here and credited on /photo-credits/. A fresh --images photo wins over a Commons photo for the same ASIN.
// --images takes a file from tools/creators-images.mjs, fetched within the last 20 hours, and puts Amazon's
// product photos on the cards it covers. Without it no Amazon image appears anywhere.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderSite } from './src/render.mjs';
import { checkEntry } from './src/images.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

export const LANE_BUDGETS = {
  'gift-exchange': [10, 15, 20, 25, 30, 50],
  toys: [10, 25, 50, 100],
  kitchen: [25, 50, 100],
};
const KEYS = ['asin', 'title', 'blurb', 'lane', 'budget', 'ages', 'interests', 'recipients', 'checked_at'];
const OPTIONAL_KEYS = ['top'];
const ASIN_RE = /^(B0[0-9A-Z]{8}|[0-9]{9}[0-9X])$/;
const TAG_RE = /^[a-z0-9]+-2[0-9]$/;
const FORBIDDEN_KEY_RE = /price|image|img|photo|rating/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// "$" in any width, then a digit in any width; or a sum spelled with USD (before or after it, U.S.D. too) or dollars.
const PRICE_RE = /[$\uFF04\uFE69]\s*[\d\uFF10-\uFF19]|\b\d+(?:\.\d+)?\s*(?:usd|dollars?)\b|\bu\.?s\.?d\.?\W{0,3}[\d\uFF10-\uFF19]/i;
// Figure, en, em and horizontal bar dashes, plus the two- and three-em, small and vertical forms, and the minus
// signs that read as a dash.
const DASH_RE = /[\u2012-\u2015\u2212\u2E3A\u2E3B\uFE31\uFE32\uFE58\uFE63]/;
// Characters that draw nothing (format characters, default-ignorables such as joiners and variation selectors, and the
// blank braille cell), which can split "$" from its digit or a claim word.
const INVISIBLE_RE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
// Price talk with no "$": a sale or a discount, slang, a sum spelled out, or a bare price-like number ("19.99", but
// not a size such as "10.25-inch").
const NUM_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)';
const PRICE_WORDS_RE = new RegExp(`\\bon[- ]sale\\b|%\\s*off\\b|\\bpercent\\s+off\\b|\\bbucks\\b|\\b${NUM_WORD}(?:[- ]${NUM_WORD})*[\\s-]+dollars?\\b|` +
  '\\b\\d+\\.\\d{2}\\b(?!\\s*-?\\s*(?:inch(?:es)?|oz|ounces?|qt|quarts?|cups?|lbs?|pounds?|mm|cm|ft|feet|ml|l|liters?|gal(?:lons?)?)\\b)', 'i');
// Popularity, quality and price claims we cannot back, in a title or a blurb: say what the product is and does.
export const CLAIM_RE = /\b(?:lov(?:e|ed|es)|beloved|hits?|favou?rites?|best[- ]?sell\w*|best[- ](?:price|value)|top[- ]?rated|highly[- ]rated|top[- ]?sell\w*|popular\w*|everyone|perfect\w*|must[- ]?haves?|expert[- ]picked|hand[- ]picked|curated|deals?|steals?|bargains?|award[- ]?winn(?:ing|ers?)|[1-5](?:\.\d)?[- ]?stars?|(?:four|five)-stars?)\b|#\s*1\b|[\u2605\u2606\u2B50]|\bbest\b(?:[^.!?:;]|\.\d){0,40}\b(?:you can buy|money can buy|on the market)\b/i;
// Hype the design rules ban: no "!" and no "elevate".
const LOUD_RE = /!|\belevat(?:e|es|ed|ing)\b/i;
// Product names that hold a claim word as part of the name.
const NAMES_RE = /\bMonopoly Deal\b/g;
// Lines aimed at a child: "kids," or "Kids:" or "hey kids", "ask your parents", "show this to a grown-up", "you'll
// love". The site is for adult buyers, so a toy's copy never speaks to the reader at all.
const CHILD_RE = /\b(?:hey|calling all|attention)\s+(?:kids|boys|girls|kiddos?)\b|\b(?:kids|boys|girls|kiddos?)(?:\s*[,!:]|\s+-\s)|\b(?:ask|show|tell)\s+(?:(?:this|it)\s+to\s+)?(?:your|a)\s+(?:mom|mum|dad|parents?|grown[- ]?ups?|grandparents?)\b|\byou(?:'|\u2019)?ll\s+love\b/i;
const YOU_RE = /\b(?:you|your|yours|you'?(?:ll|re|ve|d)|you\u2019(?:ll|re|ve|d))\b/i;
const DAY_MS = 24 * 60 * 60 * 1000;
// Amazon allows keeping an image link for 24 hours; a build takes a file up to 20 hours old, leaving 4 to publish.
const IMAGES_MAX_MS = 20 * 60 * 60 * 1000;
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

// Every catalog string can reach a card, so each one gets the card rules.
function checkChars(value, name, err) {
  if (PRICE_RE.test(value)) err(`${name} must not show a price ($ and a digit)`);
  const words = value.match(PRICE_WORDS_RE);
  if (words) err(`${name} must not name a price, a sale or a discount ("${words[0]}")`);
  if (DASH_RE.test(value) || value.includes('--')) err(`${name} must not contain an em or en dash, or "--" for one`);
  if (EMOJI_RE.test(value)) err(`${name} must not contain an emoji`);
  if (INVISIBLE_RE.test(value)) err(`${name} must not contain an invisible character (U+${value.match(INVISIBLE_RE)[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`);
}

function checkText(value, name, max, err) {
  if (typeof value !== 'string' || !value.trim()) return err(`${name} must be a non-empty string`);
  const len = [...value].length;
  if (len > max) err(`${name} is ${len} chars, the limit is ${max}`);
  checkChars(value, name, err);
}

function checkList(value, name, err) {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) {
    return err(`${name} must be an array of non-empty strings`);
  }
  value.forEach((v, i) => checkChars(v, `${name}[${i}]`, err));
}

// Returns a list of error strings; empty means every row is valid. `now` is the build date: a checked_at more
// than a day after it (clock skew) is a typo, and it would retitle every "best gifts of {year}" page.
export function validateRows(rows, labels = [], now = new Date()) {
  const errors = [];
  const seen = new Map(); // lane -> Map(asin -> label of first row)
  const titles = new Map(); // asin -> [title, label]: one product, one name, in every lane
  const latest = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
  rows.forEach((row, i) => {
    const label = labels[i] ?? `row ${i + 1}`;
    const where = typeof row?.asin === 'string' ? `${label} (${row.asin})` : label;
    const err = (msg) => errors.push(`${where}: ${msg}`);
    if (!row || typeof row !== 'object' || Array.isArray(row)) return err('must be an object');

    for (const key of Object.keys(row)) {
      if (FORBIDDEN_KEY_RE.test(key)) err(`key "${key}" is not allowed: no stored prices, images or ratings (Amazon rules)`);
      else if (!KEYS.includes(key) && !OPTIONAL_KEYS.includes(key)) err(`unknown key "${key}"`);
    }
    for (const key of KEYS) if (!Object.hasOwn(row, key)) err(`missing key "${key}"`);

    const { asin, lane, budget, ages } = row;
    if (typeof asin !== 'string' || !ASIN_RE.test(asin)) {
      err(`asin ${JSON.stringify(asin)} is not an ASIN (B0 and 8 capitals or digits) or an ISBN-10`);
    }
    checkText(row.title, 'title', 70, err);
    checkText(row.blurb, 'blurb', 110, err);
    for (const field of ['title', 'blurb']) {
      const v = row[field];
      if (typeof v !== 'string') continue;
      const claim = v.replace(NAMES_RE, '').replace(/[\u2010\u2011]/g, '-').replace(/\s+/g, ' ').match(CLAIM_RE);
      if (claim) err(`${field} makes a claim we cannot back ("${claim[0]}"); say what the product is and does`);
      const loud = v.match(LOUD_RE);
      if (loud) err(`${field} uses "${loud[0]}"; say it plainly, with no "!" and no "elevate"`);
      const child = v.match(CHILD_RE) || (row.lane === 'toys' && field === 'blurb' && v.match(YOU_RE)); // titles are product names
      if (child) err(`${field} speaks to a child ("${child[0]}"); write for the adult buying the gift`);
    }
    if (typeof asin === 'string' && typeof row.title === 'string') {
      const first = titles.get(asin);
      if (!first) titles.set(asin, [row.title, label]);
      else if (first[0] !== row.title) err(`title differs from ${first[1]}, which links the same product`);
    }

    if (!Object.hasOwn(LANE_BUDGETS, lane)) {
      err(`lane ${JSON.stringify(lane)} must be one of ${Object.keys(LANE_BUDGETS).join(', ')}`);
    } else {
      if (!LANE_BUDGETS[lane].includes(budget)) {
        err(`budget ${JSON.stringify(budget)} is not a ${lane} band (${LANE_BUDGETS[lane].join(', ')})`);
      }
      if (lane === 'toys') {
        const ok = Array.isArray(ages) && ages.length === 2 && ages.every(Number.isInteger) &&
          ages[0] >= 0 && ages[0] <= ages[1] && ages[1] <= 99;
        if (!ok) err('ages must be [min, max] in whole years, 0 to 99, min <= max');
      } else if (ages !== null) {
        err('ages must be null outside the toys lane');
      }
      if (typeof asin === 'string') {
        if (!seen.has(lane)) seen.set(lane, new Map());
        const first = seen.get(lane).get(asin);
        if (first) err(`duplicate asin in ${lane}, first at ${first}`);
        else seen.get(lane).set(asin, label);
      }
    }

    checkList(row.interests, 'interests', err);
    checkList(row.recipients, 'recipients', err);
    if (Object.hasOwn(row, 'top') && typeof row.top !== 'boolean') err('top must be true or false');
    const d = row.checked_at;
    if (typeof d !== 'string' || !DATE_RE.test(d) || Number.isNaN(Date.parse(d)) ||
        new Date(d).toISOString().slice(0, 10) !== d) {
      err('checked_at must be a real date, YYYY-MM-DD');
    } else if (d > latest) {
      err(`checked_at ${d} is in the future (the build date is ${now.toISOString().slice(0, 10)})`);
    }
  });
  return errors;
}

export function validateConfig(config, { release = false } = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return ['config must be an object'];
  const errors = [];
  if (typeof config.name !== 'string' || !config.name.trim()) errors.push('name must be a non-empty string');
  let url = null;
  try { url = new URL(config.baseUrl); } catch {}
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash ||
      config.baseUrl.replace(/\/$/, '') !== url.origin) {
    errors.push(`baseUrl ${JSON.stringify(config.baseUrl)} must be an https origin with no path, like https://gifts.example.com`);
  }
  // Pinterest's domain claim code, put on the home page only; empty until the claim.
  const pin = config.pinterestDomainVerify;
  if (pin !== undefined && !(pin === '' || (typeof pin === 'string' && /^[0-9a-f]{32}$/.test(pin)))) {
    errors.push('pinterestDomainVerify must be empty or the 32 hex characters Pinterest gives');
  }
  const tags = config.tags;
  if (!tags || typeof tags !== 'object') return [...errors, 'tags must be an object'];
  for (const ch of ['default', 'x', 'reddit']) if (!Object.hasOwn(tags, ch)) errors.push(`tags.${ch} is missing`);
  for (const [ch, tag] of Object.entries(tags)) {
    if (tag === 'PENDING' && !release) continue;
    if (typeof tag !== 'string' || !TAG_RE.test(tag)) {
      errors.push(`tags.${ch} ${JSON.stringify(tag)} ${release ? 'must be a real tracking ID for --release' : 'must be PENDING or a tracking ID'}, like yourname-20`);
    }
  }
  return errors;
}

export function loadCatalog(dir) {
  const rows = [];
  const labels = [];
  const errors = [];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return { rows, labels, errors: [`catalog folder ${dir} not found (pass --catalog <dir>)`] };
  }
  // Catalog files are <name>.json. Sidecars such as <name>.evidence.json (curators' notes, which may hold
  // prices) are never read.
  for (const file of fs.readdirSync(dir).filter((f) => /^[^.]+\.json$/.test(f)).sort()) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (e) {
      errors.push(`${file}: not valid JSON (${e.message})`);
      continue;
    }
    if (!Array.isArray(data)) {
      errors.push(`${file}: must be an array of rows`);
      continue;
    }
    data.forEach((row, i) => { rows.push(row); labels.push(`${file}[${i}]`); });
  }
  if (!rows.length && !errors.length) errors.push(`no catalog rows in ${dir}`);
  return { rows, labels, errors };
}

// Reads a --images file (tools/creators-images.mjs). Returns { images: ASIN -> { medium, large }, errors }; any
// error refuses the whole file. now is the build time.
export function loadImages(file, tag, now = new Date()) {
  const fail = (msgs) => ({ images: null, errors: msgs.map((m) => `${path.basename(file)}: ${m}`) });
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fail([`not readable JSON (${e.message})`]); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(['must be an object']);
  const errors = [];
  const at = typeof data.fetched_at === 'string' && ISO_TIME_RE.test(data.fetched_at) ? Date.parse(data.fetched_at) : NaN;
  if (Number.isNaN(at)) errors.push(`fetched_at ${JSON.stringify(data.fetched_at)} is not a UTC time like 2026-12-02T20:00:00.000Z`);
  else if (at > now.getTime()) errors.push(`fetched_at ${data.fetched_at} is in the future (the build time is ${now.toISOString()})`);
  else if (now.getTime() - at > IMAGES_MAX_MS) {
    errors.push(`fetched_at ${data.fetched_at} is ${((now.getTime() - at) / 3600000).toFixed(1)} hours old, over the 20-hour limit; fetch the images again`);
  }
  if (data.partnerTag !== tag) errors.push(`partnerTag ${JSON.stringify(data.partnerTag)} is not the config's default tag ${JSON.stringify(tag)}`);
  const images = {};
  if (!data.items || typeof data.items !== 'object' || Array.isArray(data.items)) errors.push('items must be an object of ASIN to { medium, large }');
  else {
    for (const [asin, entry] of Object.entries(data.items)) {
      const e = ASIN_RE.test(asin) ? checkEntry(entry) : 'is not an ASIN';
      if (e) errors.push(`items.${asin} ${e}`);
      else images[asin] = Object.fromEntries(['medium', 'large'].map((k) => [k, { url: entry[k].url, width: entry[k].width, height: entry[k].height }]));
    }
  }
  return errors.length ? fail(errors) : { images, errors: [] };
}

// Wikimedia Commons photos of the exact product, hosted on our site (static/photos/, outside catalog/), under one of
// these licenses. The deed is null only for public domain.
const COMMONS_LICENSES = {
  CC0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'Public domain': null,
  'CC BY 2.0': 'https://creativecommons.org/licenses/by/2.0/',
  'CC BY 3.0': 'https://creativecommons.org/licenses/by/3.0/',
  'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC BY-SA 2.0': 'https://creativecommons.org/licenses/by-sa/2.0/',
  'CC BY-SA 3.0': 'https://creativecommons.org/licenses/by-sa/3.0/',
  'CC BY-SA 4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
};
const COMMONS_KEYS = ['asin', 'file', 'width', 'height', 'title', 'author', 'license', 'license_url', 'source_url', 'changes', 'checked_at'];
const COMMONS_PAGE = 'https://commons.wikimedia.org/wiki/';
const SOURCE_RE = /^https:\/\/commons\.wikimedia\.org\/wiki\/File:[A-Za-z0-9._(),~%-]+$/;
const DEED_RE = /^https:\/\/creativecommons\.org\/(?:licenses\/by(?:-sa)?\/[234]\.0|publicdomain\/zero\/1\.0)\/$/;
const NOT_PLAIN_RE = /[<>"'`\\]|:\/\/|\bwww\.|\bhttps?:/i; // markup, quote-breaking characters, URLs
const PHOTO_MAX = 1200;
export const CREDITS_PAGE = 'photo-credits/index.html';
// A Commons file title as the manifest spells it: dashes as a hyphen, a straight apostrophe as a curly one.
export const creditText = (s) => s.replace(/[\u2012-\u2015\u2212]/g, '-').replace(/'/g, '\u2019');

// A JPEG's pixel size, or why it cannot ship: not a JPEG, bytes after its end, or metadata: any APP1 to APP15
// segment (EXIF, XMP, ICC, IPTC), a comment, or an APP0 that is more than a bare JFIF header (a thumbnail).
export function jpegInfo(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return { error: 'is not a JPEG' };
  let size = null;
  let i = 2;
  while (i + 1 < buf.length) {
    if (buf[i] !== 0xff) return { error: `is not a well-formed JPEG (byte ${i})` };
    const m = buf[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd9) return i + 2 !== buf.length ? { error: 'has bytes after its end' } : size || { error: 'has no frame header' };
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (i + 4 > buf.length) break;
    const len = buf.readUInt16BE(i + 2);
    const seg = buf.subarray(i + 4, i + 2 + len);
    if ((m >= 0xe1 && m <= 0xef) || m === 0xfe) return { error: `holds metadata (a 0x${m.toString(16).toUpperCase()} segment)` };
    if (m === 0xe0 && !(len === 16 && seg.subarray(0, 5).toString('latin1') === 'JFIF\0' && seg[12] === 0 && seg[13] === 0)) {
      return { error: 'holds metadata (an APP0 segment that is not a bare JFIF header)' };
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && len >= 7) size = { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
    // A scan's coded data runs to the next marker that is not a stuffed zero or a restart.
    if (m === 0xda) while (i + 1 < buf.length && !(buf[i] === 0xff && buf[i + 1] !== 0 && !(buf[i + 1] >= 0xd0 && buf[i + 1] <= 0xd7))) i++;
  }
  return { error: 'is not a well-formed JPEG (no end marker)' };
}

// Reads the Commons photo manifest; the photo files sit beside it. rows: the catalog. Returns { commons: ASIN ->
// { src, width, height, title, author, license, license_url, source_url, changes, bytes }, errors }; any error
// refuses the whole file.
export function loadCommons(file, rows, now = new Date()) {
  const fail = (msgs) => ({ commons: null, errors: msgs.map((m) => `${path.basename(file)}: ${m}`) });
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fail([`not readable JSON (${e.message})`]); }
  if (!Array.isArray(data)) return fail(['must be an array of photo entries']);
  const asins = new Set(rows.map((r) => r.asin));
  const errors = [];
  const commons = {};
  data.forEach((e, i) => {
    const err = (m) => errors.push(`[${i}] ${m}`);
    if (!e || typeof e !== 'object' || Array.isArray(e)) return err('must be an object');
    for (const k of Object.keys(e)) if (!COMMONS_KEYS.includes(k)) err(`key "${k}" is not allowed`);
    for (const k of COMMONS_KEYS) if (!Object.hasOwn(e, k)) err(`lacks ${k}`);
    if (typeof e.asin !== 'string' || !ASIN_RE.test(e.asin) || !asins.has(e.asin)) return err(`asin ${JSON.stringify(e.asin)} is not in the catalog`);
    if (Object.hasOwn(commons, e.asin)) return err(`asin ${e.asin} already has a photo`);
    // The credit text only reaches the credits page, never a card, so it gets the text rules but not the price rules.
    for (const [k, max] of [['title', 200], ['author', 120], ['changes', 80]]) {
      const v = e[k];
      if (typeof v !== 'string' || !v.trim()) { err(`${k} must be a non-empty string`); continue; }
      if ([...v].length > max) err(`${k} is ${[...v].length} chars, the limit is ${max}`);
      if (DASH_RE.test(v) || v.includes('--')) err(`${k} must not contain an em or en dash, or "--" for one`);
      if (EMOJI_RE.test(v)) err(`${k} must not contain an emoji`);
      if (INVISIBLE_RE.test(v)) err(`${k} must not contain an invisible character`);
      if (NOT_PLAIN_RE.test(v)) err(`${k} must be plain text, with no markup, quote or URL (${JSON.stringify(v.match(NOT_PLAIN_RE)[0])})`);
    }
    if (typeof e.title === 'string' && !/^File:[^/]+\.(?:jpe?g|png|tiff?|webp)$/i.test(e.title)) err(`title ${JSON.stringify(e.title)} is not a Commons file title`);
    if (!Object.hasOwn(COMMONS_LICENSES, e.license)) err(`license ${JSON.stringify(e.license)} is not one of ${Object.keys(COMMONS_LICENSES).join(', ')}`);
    else if (e.license_url !== COMMONS_LICENSES[e.license] || (e.license_url !== null && !DEED_RE.test(e.license_url))) {
      err(`license_url ${JSON.stringify(e.license_url)} is not the deed for ${e.license}`);
    }
    let page = null;
    try { if (typeof e.source_url === 'string' && SOURCE_RE.test(e.source_url)) page = decodeURIComponent(e.source_url.slice(COMMONS_PAGE.length)).replace(/_/g, ' '); } catch {}
    if (page === null) err(`source_url ${JSON.stringify(e.source_url)} is not a https://commons.wikimedia.org/wiki/File: page`);
    else if (creditText(page) !== e.title) err(`source_url is the page of ${JSON.stringify(page)}, not of the title`);
    if (typeof e.checked_at !== 'string' || !DATE_RE.test(e.checked_at) || Number.isNaN(Date.parse(e.checked_at)) || Date.parse(e.checked_at) > now.getTime() + DAY_MS) {
      err(`checked_at ${JSON.stringify(e.checked_at)} is not a past date like 2026-12-02`);
    }
    if (![e.width, e.height].every((n) => Number.isInteger(n) && n >= 1 && n <= PHOTO_MAX)) err(`width and height must be whole numbers from 1 to ${PHOTO_MAX}`);
    if (e.file !== `${e.asin}.jpg`) return err(`file ${JSON.stringify(e.file)} must be ${e.asin}.jpg`);
    let bytes;
    try { bytes = fs.readFileSync(path.join(path.dirname(file), e.file)); } catch { return err(`file ${e.file} is not beside the manifest`); }
    const info = jpegInfo(bytes);
    if (info.error) return err(`file ${e.file} ${info.error}`);
    if (info.width !== e.width || info.height !== e.height) err(`file ${e.file} is ${info.width} x ${info.height}, not ${e.width} x ${e.height}`);
    const { title, author, license, license_url, source_url, changes } = e;
    commons[e.asin] = { src: `/photos/${e.file}`, width: e.width, height: e.height, title, author, license, license_url, source_url, changes, bytes };
  });
  return errors.length ? fail(errors) : { commons, errors: [] };
}

// The disclosure sentences, spelled out here so an edit to the templates cannot quietly drop them.
export const FOOTER_SENTENCE = 'As an Amazon Associate we earn from qualifying purchases.';
export const STRIP_SENTENCE = 'We earn a commission when you buy through our links.';
// Written into every build folder; the build clears only a folder that holds it.
export const BUILD_MARKER = '.pressure-gifts-build';
const BUY_RE = /^https:\/\/www\.amazon\.com\/dp\/(?:B0[0-9A-Z]{8}|[0-9]{9}[0-9X])\?tag=([^&#]*)$/;
const REL = 'sponsored nofollow noopener';
// A start tag with its attributes; quoted values may hold ">".
const START_TAG_RE = /<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", dollar: '$', colon: ':', sol: '/', period: '.', nbsp: ' ', num: '#' };
// Character references as a browser reads them, so "&#36;5" is "$5" and "https&colon;//" is a link.
const decode = (v) => v.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));?/gi, (m, d, x, n) =>
  d || x ? String.fromCodePoint(Math.min(Number.parseInt(d || x, d ? 10 : 16), 0x10ffff)) : NAMED[n.toLowerCase()] ?? m);
const attrsOf = (raw, read = decode) => {
  const out = {};
  for (const [, k, a, b, c] of raw.matchAll(ATTR_RE)) {
    const key = k.toLowerCase();
    if (!Object.hasOwn(out, key)) out[key] = read(a ?? b ?? c ?? '');
  }
  return out;
};
const classes = (a) => (a.class || '').split(/\s+/).filter(Boolean);
const AMAZON_MEDIA_RE = /media-amazon\.com|images-amazon\.com|ssl-images-amazon|amazon-adsystem/i;
// With --images, the one place an Amazon image host may appear: an <img> drawn for a card whose src and srcset are,
// byte for byte, the ones render.mjs and picks.js write from the file's entry for that card's ASIN, with no other
// attribute naming such a host.
const isPhoto = (attrs, entry) => Boolean(entry) && attrs.src === entry.medium.url &&
  attrs.srcset === `${entry.medium.url} ${entry.medium.width}w, ${entry.large.url} ${entry.large.width}w` &&
  Object.entries(attrs).every(([k, v]) => k === 'src' || k === 'srcset' || !AMAZON_MEDIA_RE.test(v));
const entryFor = (images, asin) => (images && typeof asin === 'string' && Object.hasOwn(images, asin) ? images[asin] : null);
// A card's hosted Commons photo: only where no fresh Amazon photo covers its ASIN.
const ownFor = (images, commons, asin) => (entryFor(images, asin) ? null : entryFor(commons, asin));
// The Save to Pinterest link: Pinterest's save page naming one of our pages and one of our pin images, nothing else.
const PIN_SAVE_RE = /^https:\/\/www\.pinterest\.com\/pin\/create\/button\/\?url=([^&#]+)&media=([^&#]+)&description=([^&#]*)$/;
const isPinSave = (href, own) => {
  const m = href.match(PIN_SAVE_RE);
  try {
    const [u, media] = m ? [new URL(decodeURIComponent(m[1])), new URL(decodeURIComponent(m[2]))] : [];
    return Boolean(m) && u.protocol === 'https:' && u.host === own && media.protocol === 'https:' && media.host === own &&
      /^\/pins\/[a-z0-9-]+\.png$/.test(media.pathname) && !media.search && !media.hash;
  } catch { return false; }
};
const isOwn = (attrs, e) => Boolean(e) && attrs.src === e.src && attrs.width === String(e.width) && attrs.height === String(e.height) && !Object.hasOwn(attrs, 'srcset');

const ATTR_AT_RE = new RegExp(ATTR_RE.source, 'dg');
// The spans of a page's card photos (isPhoto, read from the raw attributes, inside a <li class="card">), each as
// [start, end, values]: values are the spans of the src and srcset values isPhoto read (the first of each name, as
// attrsOf and a browser take), the only part of the tag the host and price checks may skip.
function photoSpans(s, images) {
  const spans = [];
  let asin = null;
  let end = -1;
  for (const m of s.matchAll(START_TAG_RE)) {
    const name = m[1].toLowerCase();
    if (name === 'li' && classes(attrsOf(m[2])).includes('card')) {
      const close = s.slice(m.index).search(/<\/li\s*>/i);
      [asin, end] = [attrsOf(m[2])['data-asin'], close < 0 ? s.length : m.index + close];
    } else if (name === 'img' && m.index < end && isPhoto(attrsOf(m[2], (v) => v), entryFor(images, asin))) {
      const base = m.index + 1 + m[1].length;
      const seen = new Set();
      const values = [];
      for (const a of m[2].matchAll(ATTR_AT_RE)) {
        const key = a[1].toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const v = a.indices[2] ?? a.indices[3] ?? a.indices[4];
        if ((key === 'src' || key === 'srcset') && v) values.push([base + v[0], base + v[1]]);
      }
      spans.push([m.index, m.index + m[0].length, values]);
    }
  }
  return spans;
}

// The open elements around a point in the page, outermost first, each as { name, attrs }.
function ancestors(s, at) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let m;
  while ((m = re.exec(s)) && m.index < at) {
    const name = m[2].toLowerCase();
    if (m[1]) {
      const i = stack.map((e) => e.name).lastIndexOf(name);
      if (i >= 0) stack.length = i;
    } else if (!VOID.has(name) && !m[3].trim().endsWith('/')) {
      stack.push({ name, attrs: attrsOf(m[3]) });
      if (name === 'script' || name === 'style') { // raw text: skip to the end tag
        const close = s.toLowerCase().indexOf(`</${name}`, re.lastIndex);
        if (close < 0 || close > at) break;
        re.lastIndex = close;
      }
    }
  }
  return stack;
}

// CSS rules as [selector, declarations, the first hiding declaration], from every block that applies on screen (print-only blocks are skipped).
const parsedCss = new Map();
function cssRules(css) {
  if (parsedCss.has(css)) return parsedCss.get(css);
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const walk = (from, to, skip) => {
    let i = from;
    while (i < to) {
      // Read as browsers do: a "{" in a quoted or escaped selector value is not the body, a string ends at a newline,
      // a quote inside an unquoted url() starts none, and a statement at-rule (@import ...;) ends at its ";", so the
      // next rule's selector starts after it.
      let open = -1;
      let start = i;
      for (let k = i, q = null, lead = ''; k < to; k++) {
        const ch = src[k];
        if (!lead && !/[\s;}]/.test(ch)) lead = ch;
        if (ch === '\\') k++;
        else if (q) { if (ch === q || ch === '\n' || ch === '\r' || ch === '\f') q = null; } else if (ch === '"' || ch === "'") q = ch;
        else if (/^url\(\s*[^'"\s)]/i.test(src.slice(k, k + 6)) && !/[\w-]/.test(src[k - 1] || '')) {
          const close = src.indexOf(')', k);
          if (close > k && close < to) k = close;
        } else if (ch === ';' && lead === '@') { start = k + 1; lead = ''; }
        else if (ch === '{') { open = k; break; }
      }
      if (open < 0) {
        open = src.indexOf('{', i);
        start = i;
      }
      if (open < 0 || open >= to) return;
      const prelude = src.slice(start, open).replace(/^[\s;}]+/, '').trim();
      let depth = 1;
      let j = open + 1;
      for (let q = null; j < to && depth; j++) {
        const ch = src[j];
        if (q) { if (ch === '\\') j++; else if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch;
        else if (ch === '{') depth++; else if (ch === '}') depth--;
      }
      if (prelude.startsWith('@')) {
        // Print-only means every query in the list is for print: "not print" and "print, (max-width: 40rem)" reach screens.
        const printOnly = /^@media\b/i.test(prelude) && prelude.slice(6).split(',').every((q) => /^\s*(?:only\s+)?print\b/i.test(q));
        if (/^@(?:media|supports|container|layer|document)\b/i.test(prelude)) walk(open + 1, j - 1, skip || printOnly);
      } else if (!skip) {
        const body = src.slice(open + 1, j - 1);
        rules.push([prelude, body, declarations(body).find(hides)]);
      }
      i = j;
    }
  };
  walk(0, src.length, false);
  if (parsedCss.size > 50) parsedCss.clear();
  parsedCss.set(css, rules);
  return rules;
}

// "prop: value" pairs, split on ";" outside quotes and brackets.
function declarations(body) {
  const out = [];
  let cur = '';
  let depth = 0;
  let q = null;
  for (const ch of `${body};`) {
    if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '(') depth++; else if (ch === ')') depth--;
    else if (ch === ';' && !depth) {
      const k = cur.indexOf(':');
      if (k > 0) out.push([cur.slice(0, k).trim().toLowerCase(), cur.slice(k + 1).replace(/!important/i, '').trim()]);
      cur = '';
      continue;
    }
    cur += ch;
  }
  return out;
}

const cssUnescape = (v) => v.replace(/\\([0-9a-f]{1,6})\s?/gi, (m, h) => String.fromCodePoint(Math.min(Number.parseInt(h, 16), 0x10ffff)));
const px = (v) => {
  const m = /^(-?[\d.]+)(px|pt|rem|em|%)?$/i.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return { px: n, pt: n * 4 / 3, rem: n * 16, em: n * 16, '%': n * 16 / 100 }[(m[2] || 'px').toLowerCase()];
};
// A declaration that hides text or moves it off screen, or null.
function hides([prop, value]) {
  const v = value.toLowerCase();
  const far = (x) => { const n = px(x); return (n !== null && Math.abs(n) >= 100) || /^-?\d{3,}%$/.test(x.trim()); };
  if (prop === 'display' && /\bnone\b/.test(v)) return true;
  if (prop === 'visibility' && /\b(?:hidden|collapse)\b/.test(v)) return true;
  if (prop === 'content-visibility' && /\bhidden\b/.test(v)) return true;
  if (prop === 'opacity') { const n = /%$/.test(v) ? Number.parseFloat(v) / 100 : Number.parseFloat(v); return n < 0.5; }
  if (prop === 'font-size' || prop === 'font') {
    const size = prop === 'font' ? v.replace(/\/\s*\S+/g, '') : v; // drop the line height
    if (/(?:^|[\s(,])(?:xx?-small|smaller)\b/.test(size)) return true;
    // Every length in it, so clamp(), min() and calc() count by their smallest term (leaning to yes), and a viewport
    // or container unit can shrink to nothing. In the font shorthand a bare number is the weight.
    return [...size.matchAll(/(?<![\w-])(-?[\d.]+)([a-z%]*)/g)].some(([, n, u]) => (u || prop === 'font-size') &&
      (/^(?:[sld]?v(?:w|h|i|b|min|max)|cq\w+)$/.test(u) || (px(n + u) ?? 12) < 12));
  }
  if (prop === 'clip') return v !== 'auto';
  if (prop === 'clip-path') return v !== 'none';
  if (/^(?:height|max-height|width|max-width)$/.test(prop)) return px(v) === 0;
  if (prop === 'color') return /^transparent$|^rgba?\([^)]*[,/]\s*0(?:\.0*)?\s*\)$/.test(v);
  if (/^(?:left|right|top|bottom|inset|margin|margin-left|margin-right|margin-top|margin-bottom|text-indent|translate)$/.test(prop)) return v.split(/\s+/).some(far);
  if (prop === 'transform') {
    if (/scale[xy3d]*\(\s*0?\.?0*\s*[,)]/.test(v)) return true;
    return [...v.matchAll(/translate[xyz3d]*\(([^)]*)\)/g)].some(([, args]) => args.split(/[\s,]+/).some(far));
  }
  return false;
}

const COMPOUND_RE = /^(?:\*|[\w-]+)?(?:[.#][\w-]+|\[[\w-]+\]|:{1,2}[\w-]+)*$/;
const PSEUDO_ELEMENT_RE = /::|:(?:before|after|first-line|first-letter|marker|placeholder)\b/i;
// Does one compound selector (".strip", "footer.site") fit this element? Pseudo-classes are not checked.
function fits(compound, e) {
  const tag = /^[a-z][\w-]*|^\*/i.exec(compound)?.[0].toLowerCase();
  const need = [...compound.matchAll(/\.([\w-]+)/g)].map((x) => x[1]);
  const ids = [...compound.matchAll(/#([\w-]+)/g)].map((x) => x[1]);
  const attrs = [...compound.matchAll(/\[\s*([\w-]+)/g)].map((x) => x[1].toLowerCase());
  return (!tag || tag === '*' || tag === e.name) && need.every((c) => classes(e.attrs).includes(c)) &&
    ids.every((id) => e.attrs.id === id) && attrs.every((a) => Object.hasOwn(e.attrs, a));
}

// A selector list split at its top-level commas.
function selectorParts(selector) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}
// One selector as compounds and combinators, each [...] reduced to its attribute name (any namespace prefix dropped,
// and the bracket dropped when no name can be read) and each (...) removed, nested ones too, so no space inside them
// splits it: 'html[*|lang="en" i] :is(:not(.a), p) .strip' gives ['html[lang]', ' ', ':is', ' ', '.strip'].
function selectorSteps(part) {
  let s = part.trim().replace(/\[([^\]]*)\]/g, (m, inner) => {
    const name = /([\w-]+)\s*$/.exec(inner.replace(/[~|^$*]?=[\s\S]*$/, '').replace(/^\s*(?:[\w-]*|\*)\|/, ''))?.[1];
    return name ? `[${name}]` : '';
  });
  for (let prev; prev !== s;) { prev = s; s = s.replace(/\([^()]*\)/g, ''); }
  return s.split(/\s*([\s>+~])\s*/);
}

// Could this selector style chain[k], whose ancestors are chain[0..k-1]? A selector that names the strip or the
// footer in any form (strip, footer, site) is judged by its subject alone, read both the old way and the new, so it is
// always checked. Any other one must also fit the ancestors it names, so ".answers span" does not count against the
// strip's <span>. Both lean to yes: pseudo-classes are not checked, and a + or ~ ends the ancestor check.
// Pseudo-elements (::before) style generated boxes, not the element.
function selectsAt(selector, chain, k) {
  const plain = cssUnescape(selector).replace(/\\(.)/g, '$1');
  const named = /strip|footer|\bsite\b/i.test(plain);
  // The structure is read from the raw selector in one pass: a quoted value (escapes and all) is blanked, keeping its
  // quotes and length, and an escape outside quotes is decoded, but to _ when it decodes to a bracket, paren, quote,
  // comma, combinator or space, so a "\"](" or a \]\( cannot end a bracket or split a compound.
  const blank = selector.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\([0-9a-fA-F]{1,6})\s?|\\(.)/gs, (m, hex, ch) => {
    if (m[0] !== '\\') return m[0] + '_'.repeat(m.length - 2) + m[0];
    const c = hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : ch;
    return /[\s[\]()"',>+~]/.test(c) ? '_' : c;
  });
  return selectorParts(blank).some((part) => {
    const steps = selectorSteps(part);
    if (named) {
      const old = part.trim().replace(/\([^()]*\)/g, '()').split(/\s*[\s>+~]\s*/).pop() || '';
      return [old, steps.at(-1)].some((subject) => !PSEUDO_ELEMENT_RE.test(subject) && fits(subject, chain[k]));
    }
    if (PSEUDO_ELEMENT_RE.test(steps.at(-1)) || !fits(steps.at(-1), chain[k])) return false;
    // A compound the parser could not read is judged by its subject alone, leaning to yes.
    if (steps.some((step, i) => i % 2 === 0 && !COMPOUND_RE.test(step))) return true;
    for (let i = steps.length - 3, j = k - 1; i >= 0; i -= 2, j--) {
      if (/[+~]/.test(steps[i + 1])) return true;
      while (j >= 0 && !fits(steps[i], chain[j])) j--;
      if (j < 0) return false;
    }
    return true;
  });
}

// A CSS color as [r, g, b, alpha], with var() looked up in the custom properties given; null when not a plain color.
function rgbaOf(value, vars, depth = 0) {
  const v = value.trim().toLowerCase();
  const ref = /^var\(\s*(--[\w-]+)\s*(?:,(.*))?\)$/.exec(v);
  if (ref) { const next = vars[ref[1]] ?? ref[2]; return next !== undefined && depth < 9 ? rgbaOf(next, vars, depth + 1) : null; }
  if (v === 'white' || v === 'black') return v === 'white' ? [255, 255, 255, 1] : [0, 0, 0, 1];
  let h = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v)?.[1];
  if (h) {
    if (h.length < 5) h = [...h].map((c) => c + c).join('');
    const n = h.match(/../g).map((x) => Number.parseInt(x, 16));
    return [n[0], n[1], n[2], (n[3] ?? 255) / 255];
  }
  const f = /^rgba?\(([^)]*)\)$/.exec(v)?.[1].split(/[\s,/]+/).filter(Boolean)
    .map((x, i) => Number.parseFloat(x) * (x.endsWith('%') ? (i < 3 ? 2.55 : 0.01) : 1));
  return f && f.length >= 3 && f.every(Number.isFinite) ? [f[0], f[1], f[2], f[3] ?? 1] : null;
}
// Text colored like its own background: each color the text could get, against each background behind it, from any
// rule that can reach the chain or a style attribute on it. A color that is not a plain one (inherit, currentColor)
// takes its parent's; a background that is see-through, translucent or not a plain color (transparent, none, an
// image) shows what is under it, down to the white canvas. Returns the pairs that read under 4.5 to 1, and any
// background image on the chain.
function colorClashes(sheets, chain) {
  const rules = sheets.flatMap(([, css]) => cssRules(css));
  const vars = Object.fromEntries(rules.filter(([sel]) => /^(?::root|html)$/i.test(sel.trim()))
    .flatMap(([, body]) => declarations(body).filter(([p]) => p.startsWith('--'))));
  const decls = chain.map((e, k) => [e.attrs.style || '', ...rules.filter(([sel]) => selectsAt(sel, chain, k)).map(([, body]) => body)].flatMap(declarations));
  // The nearest element at or above chain[k] that sets one of these properties, and the values it could get.
  const nearest = (k, props) => {
    for (; k >= 0; k--) {
      const values = decls[k].filter(([p]) => props.includes(p)).map(([, v]) => v);
      if (values.length) return [k, values];
    }
    return [-1, []];
  };
  // A background image (a gradient, a url or anything else) has colors the audit cannot read, so none may sit there.
  const images = decls.flat().filter(([p, v]) => (p === 'background-image' && !/^(?:none|initial|unset|revert(?:-layer)?)$/i.test(v.trim())) ||
    (p === 'background' && /(?:url|gradient|image|image-set|element|cross-fade|paint)\s*\(/i.test(v))).map(([p, v]) => `sits on a background image the audit cannot read: ${p}: ${v}`);
  const inks = (k) => {
    const [j, values] = nearest(k, ['color']);
    if (j < 0) return [['the default black', [0, 0, 0, 1]]];
    return values.flatMap((v) => { const c = rgbaOf(v, vars); return c ? [[v, c]] : inks(j - 1).map(([l, x]) => [`${v} from ${l}`, x]); });
  };
  const backs = (k) => {
    const [j, values] = nearest(k, ['background', 'background-color']);
    if (j < 0) return [['the white canvas', [255, 255, 255, 1]]];
    return values.flatMap((v) => {
      const c = rgbaOf(v, vars) ?? v.split(/\s+(?![^()]*\))/).map((t) => rgbaOf(t, vars)).findLast(Boolean);
      return c?.[3] === 1 ? [[v, c]] : backs(j - 1).map(([l, under]) => [`${v} over ${l}`, c ? mix(c, under) : under]);
    });
  };
  const n = chain.length - 1;
  const grounds = backs(n);
  return [...new Set(images), ...inks(n).flatMap(([fv, fg]) => grounds.map(([bv, bg]) => [fv, bv, contrast(fg, bg)]))
    .filter(([, , r]) => r < 4.5).map(([fv, bv, r]) => `could be colored like its background: ${fv} on ${bv} reads at ${r.toFixed(2)} to 1, under 4.5`)];
}
// A color with its alpha laid over an opaque one.
const mix = (c, under) => [...c.slice(0, 3).map((x, i) => x * c[3] + under[i] * (1 - c[3])), 1];
// WCAG contrast of a text color, its alpha blended, over an opaque background.
function contrast(fg, bg) {
  const lum = (c) => c.slice(0, 3).reduce((sum, x, i) => {
    const y = x / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (y <= 0.03928 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4);
  }, 0);
  const [a, b] = [lum(mix(fg, bg)), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

// Runs the browser's card code (assets/picks.js) on every pick in a tiny stand-in DOM, through both the finder and
// the name search, and checks each card it draws by the card rules. picks.js is our own file from this build.
function auditScriptCards(js, json, tags, images = null, commons = null) {
  const found = new Map();
  const flag = (kind, detail) => { if (!found.has(kind)) found.set(kind, `${kind} (${detail})`); };
  let data;
  try { data = JSON.parse(json); } catch { return []; }
  class El {
    constructor(tag) {
      Object.assign(this, { tag: String(tag).toLowerCase(), attrs: {}, children: [], dataset: {}, textContent: '', value: '' });
      this.classList = { add: (...c) => { this.attrs.class = [this.attrs.class, ...c].filter(Boolean).join(' '); } };
    }
    set innerHTML(v) { flag('a script-drawn card sets innerHTML', String(v).slice(0, 80)); }
    set outerHTML(v) { flag('a script-drawn card sets outerHTML', String(v).slice(0, 80)); }
    setAttribute(k, v) { this.attrs[String(k).toLowerCase()] = String(v); }
    append(...k) { this.children.push(...k); }
    replaceChildren(...k) { this.children = k; }
    addEventListener() {}
    focus() {}
  }
  // A promise stand-in that settles at once, so the whole draw runs before this function returns.
  const now = (v) => ({ then: (f) => { const r = f ? f(v) : v; return r && typeof r.then === 'function' ? r : now(r); }, catch: () => now(v) });
  const sandbox = { URLSearchParams, setTimeout: () => 0, clearTimeout() {} };
  const context = vm.createContext(sandbox);
  let script;
  try { script = new vm.Script(js, { filename: 'assets/picks.js' }); } catch (e) { return [`does not parse: ${e.message}`]; }
  const ALLOWED = new Set(['li', 'div', 'span', 'p', 'h3', 'a', 'svg', 'use', ...(images || commons ? ['img'] : [])]);
  const nodes = (n, out = []) => { if (n instanceof El) { out.push(n); n.children.forEach((c) => nodes(c, out)); } return out; };
  const textOf = (n) => (n instanceof El ? n.textContent + n.children.map(textOf).join('') : String(n));
  const check = (card, it) => {
    const all = nodes(card);
    const own = ownFor(images, commons, it.a);
    const credit = own && `/photo-credits/#p-${it.a}`;
    const photo = (n) => n.tag === 'img' && Boolean((images && isPhoto(n.attrs, entryFor(images, it.a))) || isOwn(n.attrs, own));
    if (own && !(all.some(photo) && all.some((n) => n.tag === 'a' && n.attrs.href === credit))) flag('a script-drawn card lacks its hosted photo or that photo\'s credit link', it.a);
    const words = [textOf(card), ...all.flatMap((n) => Object.entries(n.attrs).filter(([k]) => !(photo(n) && (k === 'src' || k === 'srcset'))).map(([, v]) => v))].join(' ');
    if (PRICE_RE.test(words)) flag('a script-drawn card shows "$" and a digit', `${it.a}: ${words.match(PRICE_RE)[0]}`);
    if (images && AMAZON_MEDIA_RE.test(words)) flag('a script-drawn card names an Amazon image or ad host outside its photo', it.a);
    for (const n of all) {
      if (!ALLOWED.has(n.tag)) flag(`a script-drawn card has a <${n.tag}>`, it.a);
      else if (n.tag === 'img' && !photo(n)) flag('a script-drawn card has a <img> that is not its photo from the --images file', `${it.a}: ${n.attrs.src}`);
      if (n.tag === 'use' && !/^#g-[a-z]+$/.test(n.attrs.href || '')) flag('a script-drawn card uses an outside glyph', `${it.a}: ${n.attrs.href}`);
    }
    const links = all.filter((n) => n.tag === 'a' && !(credit && n.attrs.href === credit));
    if (!links.length) flag('a script-drawn card has no Amazon link', it.a);
    for (const a of links) {
      const m = (a.attrs.href || '').match(BUY_RE);
      if (!m || !tags.has(m[1])) flag('a script-drawn card links somewhere other than amazon.com/dp with a configured tag', `${it.a}: ${a.attrs.href}`);
      if (a.attrs.rel !== REL || a.attrs.target !== '_blank') flag(`a script-drawn card's link lacks rel="${REL}" target="_blank"`, it.a);
    }
  };
  for (const it of Array.isArray(data.items) ? data.items : []) {
    const lane = (data.lanes || []).find((l) => l.id === it.l);
    const like = Array.isArray(it.g) ? `age-${it.g[0]}` : 'any';
    const runs = [['finder', `?for=${encodeURIComponent(it.l)}&budget=${it.b}&like=${like}`, lane ? [lane] : []]];
    if (typeof it.t === 'string' && it.t.trim().length >= 3) runs.push(['search', `?q=${encodeURIComponent(it.t.slice(0, 60))}`, data.lanes]);
    for (const [mode, search, lanes] of runs) {
      const els = mode === 'finder' ? { finder: new El('div') } : { q: new El('input'), results: new El('ul'), 'search-status': new El('p') };
      if (els.q) els.q.form = new El('form');
      (els.finder || els.q).dataset.src = '/assets/picks.json';
      Object.assign(sandbox, {
        document: { getElementById: (id) => els[id] || null, createElement: (t) => new El(t), createElementNS: (_, t) => new El(t) },
        fetch: () => now({ ok: true, json: () => ({ ...data, lanes, items: [it] }) }),
        location: { search, pathname: mode === 'finder' ? '/finder/' : '/search/' },
        history: { replaceState() {} },
      });
      try { script.runInContext(context, { timeout: 1000 }); } catch (e) { flag('could not draw a card', `${it.a}: ${e.message}`); continue; }
      const cards = nodes(els.finder || els.results).filter((n) => n.tag === 'li' && /(?:^|\s)card(?:\s|$)/.test(n.attrs.class || ''));
      if (!cards.length) flag(`the ${mode} drew no card for a pick`, it.a);
      for (const card of cards) check(card, it);
    }
  }
  return [...found.values()];
}

// Runs the Secret Santa script (assets/santa.js) on a tiny stand-in DOM. With names, it fills the draw form at limit and
// submits it; else it opens the reveal page at hash and, when tap is set, taps its button. Tests use it too.
export function runSanta(js, { bands, names = null, limit = String(bands[0]), hash = '', tap = true, host = 'gifts.example.com', getRandomValues = (a) => webcrypto.getRandomValues(a) }) {
  const flags = [];
  const made = [];
  class El {
    constructor(tag) { Object.assign(this, { tag, attrs: {}, children: [], dataset: {}, value: '', hidden: false, on: {} }); }
    set innerHTML(v) { flags.push(`sets innerHTML (${String(v).slice(0, 80)})`); }
    set outerHTML(v) { flags.push(`sets outerHTML (${String(v).slice(0, 80)})`); }
    insertAdjacentHTML() { flags.push('calls insertAdjacentHTML'); }
    get textContent() { return this.children.map((c) => (c instanceof El ? c.textContent : c)).join(''); }
    set textContent(v) { this.children = [String(v)]; }
    setAttribute(k, v) { this.attrs[String(k).toLowerCase()] = String(v); }
    removeAttribute(k) { delete this.attrs[String(k).toLowerCase()]; }
    append(...k) { this.children.push(...k.map((c) => (c instanceof El ? c : String(c)))); }
    replaceChildren(...k) { this.children = []; this.append(...k); }
    addEventListener(t, f) { (this.on[t] ||= []).push(f); }
    fire(t) {
      let stopped = false;
      try { for (const f of this.on[t] || []) f({ type: t, target: this, preventDefault: () => { stopped = true; } }); } catch (e) { flags.push(`fails on ${t}: ${e.message}`); }
      return stopped;
    }
    focus() {}
  }
  const ids = names ? ['santa', 'santa-form', 'santa-draw', 'santa-names', 'santa-names-err', 'santa-limit', 'santa-limit-err', 'santa-out'] : ['reveal', ...bands.map((b) => `santa-b${b}`)];
  const els = Object.fromEntries(ids.map((id) => [id, Object.assign(new El('div'), { id })]));
  (els.santa || els.reveal).dataset.bands = bands.join(' ');
  for (const b of bands) if (els[`santa-b${b}`]) els[`santa-b${b}`].hidden = true;
  if (names) {
    els['santa-names'].value = names.join('\n');
    els['santa-limit'].value = limit;
  }
  const context = vm.createContext({
    document: {
      getElementById: (id) => els[id] || null,
      createElement: (t) => { const n = new El(String(t).toLowerCase()); made.push(n); return n; },
      write: () => flags.push('calls document.write'), writeln: () => flags.push('calls document.writeln'),
    },
    location: { hash, origin: `https://${host}`, pathname: names ? '/secret-santa/' : '/secret-santa/reveal/' },
    crypto: { getRandomValues },
    TextEncoder, TextDecoder, atob, btoa,
  });
  try { new vm.Script(js, { filename: 'assets/santa.js' }).runInContext(context, { timeout: 1000 }); } catch (e) { flags.push(`does not run: ${e.message}`); }
  const prevented = names ? els['santa-form'].fire('submit') : null;
  if (!names && tap) made.find((n) => n.tag === 'button')?.fire('click');
  const all = (n) => (n instanceof El ? [n, ...n.children.flatMap(all)] : []);
  const root = els['santa-out'] || els.reveal;
  // Getters, so a test that presses more controls through els reads the page as it is then.
  return {
    flags, made, prevented, els, get text() { return root.textContent; },
    get links() { return all(root).filter((n) => n.attrs['data-url']).map((n) => ({ text: n.textContent, url: n.attrs['data-url'], copied: n.attrs['data-copied'] })); },
    get errors() { return names ? [els['santa-names-err'].textContent, els['santa-limit-err'].textContent].filter(Boolean) : []; },
    get shown() { return bands.filter((b) => els[`santa-b${b}`] && !els[`santa-b${b}`].hidden); },
  };
}

// What the draw script may never name: a way to parse a string as markup, to store something or to send it.
const SANTA_BANNED_RE = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|srcdoc|write|writeln|cookie|localStorage|sessionStorage|indexedDB|caches|fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|postMessage|eval|Function|import|window|globalThis|history|open)\b/;
export const HOSTILE_NAME = '<img src=x onerror=alert(1)>';
// Draws three names, one of them markup, and opens each link on the reveal page: every node must be one of a few
// plain tags with text in it, the form must not submit, and each link must carry the names only in its #fragment.
function auditSanta(js, page, host) {
  const found = [];
  const banned = js.match(SANTA_BANNED_RE);
  if (banned) found.push(`names ${banned[0]}; the draw writes text nodes only, stores nothing and sends nothing`);
  const form = page.match(/<form id="santa-form"[\s\S]*?<\/form>/)?.[0];
  if (!form || /\s(?:name|action|method|formaction)\s*=/i.test(form)) found.push('the draw form is missing, or has a name, action or method that could put names in a URL');
  const bands = (page.match(/<div id="santa" class="santa" data-bands="([\d ]+)">/)?.[1] || '').split(' ').map(Number).filter(Boolean);
  if (!bands.length) return [...found, 'the draw page names no spending limits'];
  const PLAIN = new Set(['h2', 'p', 'ul', 'li', 'button', 'span', 'a']);
  const check = (run, what) => {
    for (const f of run.flags) found.push(`${what} ${f}`);
    for (const n of run.made) {
      if (!PLAIN.has(n.tag)) found.push(`${what} draws a <${n.tag}>`);
      for (const [k, v] of Object.entries(n.attrs)) if (/^on/.test(k) || (k === 'href' && !/^\/(?!\/)[\w/-]*$/.test(v))) found.push(`${what} sets ${k}="${v}"`);
    }
  };
  const org = runSanta(js, { bands, names: [HOSTILE_NAME, 'Avery', 'Jordan'], host });
  check(org, 'the draw');
  if (org.prevented !== true) found.push('the draw form is not kept from submitting');
  const prefix = `https://${host}/secret-santa/reveal/#`;
  if (org.links.length !== 3 || org.links.some((l) => !l.url.startsWith(prefix) || !/^[\w-]+$/.test(l.url.slice(prefix.length)))) {
    found.push('the draw does not give one reveal link per name with the names only in its #fragment');
  }
  if (!org.links.some((l) => l.text === `Copy ${HOSTILE_NAME}'s link`)) found.push('a name with markup in it does not show as plain text on the draw');
  const before = [];
  const after = [];
  for (const l of org.links) {
    const hash = l.url.slice(l.url.indexOf('#'));
    before.push(runSanta(js, { bands, hash, tap: false, host }));
    after.push(runSanta(js, { bands, hash, host }));
  }
  [...before, ...after].forEach((r) => check(r, 'the reveal page'));
  if (!before.some((r) => r.text.startsWith(`${HOSTILE_NAME}, `)) || !after.some((r) => r.text.includes(HOSTILE_NAME))) found.push('a name with markup in it does not show as plain text on the reveal page');
  if (before.some((r) => r.shown.length) || after.some((r) => r.shown.join() !== String(bands[0]))) found.push('the reveal page does not show the picks at the link\'s limit, and only after the tap');
  const bad = runSanta(js, { bands, hash: `#${'A'.repeat(1001)}`, host });
  check(bad, 'the reveal page');
  if (bad.shown.length || !bad.text.includes('This link looks incomplete.')) found.push('the reveal page does not turn away a bad link');
  return [...new Set(found)];
}

// Audits the rendered files (dist-relative path -> content) against Amazon's rules and our own: no "$" and
// a digit in a card (server-drawn, script-drawn or added by CSS), no Amazon image, no em or en dash, no emoji,
// only tagged amazon.com/dp links, nothing loaded from or sent to another host, and both disclosures on every
// page, with no CSS or attribute that hides them. Returns error strings.
// With images (a checked --images file), a card's own photo is allowed (isPhoto) and nothing else changes.
export function auditFiles(files, config, images = null, commons = null) {
  const errors = [];
  // The only outbound links besides Amazon's: the manifest's own source and deed URLs, byte for byte, on the credits page.
  const creditUrls = new Set(Object.values(commons || {}).flatMap((e) => [e.source_url, e.license_url]).filter(Boolean));
  const tags = new Set(Object.values(config.tags));
  const own = new URL(config.baseUrl).host;
  // The host a URL reaches from one of our pages, or its scheme when that is not http(s); null when it is ours.
  const foreign = (u) => {
    let x;
    try { x = new URL(u.trim(), `https://${own}/`); } catch { return 'an unreadable URL'; }
    const h = /^https?:$/.test(x.protocol) ? x.host : x.protocol;
    return h === own ? null : h;
  };
  const loadsFrom = (u) => { const h = foreign(u); return h === 'data:' ? null : h; };
  const sheets = Object.entries(files).filter(([rel]) => rel.endsWith('.css')).map(([rel, c]) => [rel, String(c)]);
  const hidden = new Set(); // CSS findings, reported once per rule
  const clashes = new Map(); // color findings by ancestor chain and page styles, which most pages share
  const jsChecks = (rel, s, bad) => {
    for (const [u] of s.matchAll(/(?:https?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s'"]*/gi)) {
      const h = foreign(u);
      if (h && h !== 'www.w3.org' && !(h === 'www.amazon.com' && /^https:\/\/www\.amazon\.com\/dp\/$/.test(u))) bad(`names ${u}`);
    }
    for (const [, t] of s.matchAll(/["'`]([a-z0-9]+-2[0-9])["'`]/g)) if (!tags.has(t)) bad(`names tag ${t}, which is not in the config`);
  };
  for (const [rel, content] of Object.entries(files)) {
    if (!/\.(html|css|js|json|xml)$/.test(rel)) continue;
    const s = String(content);
    const bad = (msg) => errors.push(`${rel}: ${msg}`);
    // The file with its allowed photos' src and srcset values taken out (blanked to the same length in a page), for the
    // host and price checks; the rest of each photo's tag stays in.
    const photos = images && rel.endsWith('.html') ? photoSpans(s, images) : [];
    let plain = photos.flatMap(([, , values]) => values).reduce((x, [a, b]) => x.slice(0, a) + ' '.repeat(b - a) + x.slice(b), s);
    if (images && rel.endsWith('.json')) {
      try {
        const data = JSON.parse(s);
        for (const it of Array.isArray(data?.items) ? data.items : []) {
          if (!Object.hasOwn(it, 'p')) continue;
          const want = entryFor(images, it.a);
          if (want && JSON.stringify(it.p) === JSON.stringify(want)) delete it.p;
          else bad(`card ${it.a} has a photo that is not the one the --images file holds for it`);
        }
        plain = JSON.stringify(data);
      } catch {}
    }
    if (rel.endsWith('.json')) {
      try {
        for (const it of JSON.parse(s)?.items ?? []) {
          const e = Object.hasOwn(it, 'o') ? ownFor(images, commons, it.a) : null;
          if (Object.hasOwn(it, 'o') && JSON.stringify(it.o) !== JSON.stringify(e && { src: e.src, width: e.width, height: e.height })) {
            bad(`card ${it.a} has a hosted photo that is not the one the photo manifest holds for it`);
          }
        }
      } catch {}
    }
    if (DASH_RE.test(s)) bad('has an em or en dash');
    if (EMOJI_RE.test(s)) bad(`has an emoji (${s.match(EMOJI_RE)[0]})`);
    if (AMAZON_MEDIA_RE.test(plain)) bad('names an Amazon image or ad host');
    for (const [, u] of s.matchAll(/(?:url\(|@import\s*(?:url\()?)\s*['"]?([^'")\s;]+)/gi)) if (loadsFrom(u)) bad(`loads ${u} from another host`);
    for (const [, t] of decode(s).matchAll(/amazon\.com\/dp\/[^\s"'<>?\\]*\?tag=([^&"'<>\s\\]*)/g)) if (!tags.has(t)) bad(`links Amazon with tag ${t}, which is not in the config`);
    if (rel.endsWith('.js')) jsChecks(rel, s, bad);
    if (rel.endsWith('.css')) {
      for (const [sel, body] of cssRules(s)) {
        for (const [prop, value] of declarations(body)) {
          if (prop === 'content' && PRICE_RE.test(cssUnescape(value))) bad(`CSS ${sel} adds "$" and a digit: ${value}`);
        }
      }
    }
    if (rel.endsWith('.json')) {
      let data = null;
      try { data = JSON.parse(s); } catch { bad('is not valid JSON'); }
      if (data && Object.hasOwn(data, 'tag') && !tags.has(data.tag)) bad(`tag ${data.tag} is not in the config`);
      for (const it of Array.isArray(data?.items) ? data.items : []) {
        if (PRICE_RE.test(JSON.stringify([it.t, it.d, it.c, it.k, it.i, it.r]))) bad(`card ${it.a} shows "$" and a digit`);
      }
    }
    if (!rel.endsWith('.html')) continue;

    // Cards: any <li> whose class list holds "card", wherever the attribute sits.
    const cards = [];
    for (const m of s.matchAll(START_TAG_RE)) {
      if (m[1].toLowerCase() !== 'li' || !classes(attrsOf(m[2])).includes('card')) continue;
      const close = s.slice(m.index).search(/<\/li\s*>/i);
      cards.push([m.index, close < 0 ? s.length : m.index + close, attrsOf(m[2])['data-asin']]);
    }
    for (const [a, b] of cards) {
      const c = plain.slice(a, b);
      const price = decode(c).match(PRICE_RE) || decode(c.replace(/<[^>]*>/g, '')).match(PRICE_RE);
      if (price) bad(`a card shows "$" and a digit: ${price[0]}`);
    }
    let buys = 0;
    const inline = []; // inline <style> and <script> bodies
    for (const m of s.matchAll(START_TAG_RE)) {
      const [t, rawName, raw] = m;
      const name = rawName.toLowerCase();
      const at = attrsOf(raw);
      const photo = photos.some(([a]) => a === m.index);
      if (name === 'style' || (name === 'script' && !at.src && !/json/i.test(at.type || ''))) {
        const close = s.toLowerCase().indexOf(`</${name}`, m.index + t.length);
        inline.push([name, s.slice(m.index + t.length, close < 0 ? s.length : close)]);
      }
      if (name === 'img' && /amazon/i.test(t) && !photo) bad(`has an Amazon <img>: ${t}`);
      else if (name === 'img' && !photo) {
        const [a, b, asin] = cards.find(([x, y]) => x < m.index && m.index < y) || [];
        if (!isOwn(at, ownFor(images, commons, asin))) bad(`has an <img> that is not its card's photo: ${t}`);
        else if (!s.slice(a, b).includes(`href="/photo-credits/#p-${asin}"`)) bad(`card ${asin} shows a hosted photo with no credit link`);
      }
      if (name === 'meta' && /refresh/i.test(at['http-equiv'] || '')) bad(`has a meta refresh: ${t}`);
      if (name === 'base') bad(`has a <base> tag: ${t}`);
      const href = at.href ?? at['xlink:href'];
      const pinSave = name === 'a' && href !== undefined && isPinSave(href, own);
      if (pinSave && (at.rel !== 'noopener' || at.target !== '_blank' || cards.some(([a, b]) => a < m.index && m.index < b))) {
        bad(`Save to Pinterest link lacks rel="noopener" target="_blank" or sits in a card: ${t}`);
      }
      if (!pinSave && (name === 'a' || name === 'area') && href !== undefined && foreign(href) && !(rel === CREDITS_PAGE && name === 'a' && creditUrls.has(href))) {
        buys++;
        const ok = href.match(BUY_RE);
        if (!ok || !tags.has(ok[1])) bad(`outbound link is not amazon.com/dp with a configured tag: ${href}`);
        if (at.rel !== REL || at.target !== '_blank') bad(`outbound link lacks rel="${REL}" target="_blank": ${t}`);
        if (!cards.some(([a, b]) => a < m.index && m.index < b)) bad(`outbound link sits outside a card the audit can read: ${t}`);
      }
      if (at.rel === 'canonical') continue;
      for (const k of ['src', 'srcset', 'poster', 'data', 'action', 'formaction', 'background', 'ping', ...(name === 'a' || name === 'area' ? [] : ['href', 'xlink:href'])]) {
        if (!Object.hasOwn(at, k) || (photo && (k === 'src' || k === 'srcset'))) continue;
        const urls = k === 'srcset' ? at[k].split(',').map((x) => x.trim().split(/\s+/)[0]) : [at[k]];
        for (const u of urls) if (u && loadsFrom(u)) bad(`loads ${u} from another host: ${t}`);
      }
    }
    if (buys && !cards.length) bad('has Amazon links but no card the audit can read');
    for (const [name, body] of inline) if (name === 'script') jsChecks(rel, body, bad);

    const footer = s.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] ?? '';
    if (!footer.includes(FOOTER_SENTENCE)) bad('footer lacks the Amazon Associate sentence');
    const strip = s.indexOf(STRIP_SENTENCE);
    if (strip < 0 || strip < s.indexOf('<body') || strip > s.search(/<header\b/)) bad('has no disclosure strip above the header');

    // Nothing may hide either disclosure: no hiding attribute on an element around it, and no CSS rule (in a
    // stylesheet, a <style> block or a style attribute) that could reach one of those elements and hides text.
    const sheetsHere = [...sheets, ...inline.filter(([n]) => n === 'style').map(([, body]) => [`${rel} <style>`, body])];
    for (const [what, at] of [['disclosure strip', strip], ['footer sentence', s.indexOf(FOOTER_SENTENCE, Math.max(0, s.search(/<footer\b/)))]]) {
      if (at < 0) continue;
      const chain = ancestors(s, at);
      for (const e of chain) {
        if (e.name === 'details' || e.name === 'noscript') bad(`the ${what} sits in a <${e.name}>, which can hide it`);
        const attr = ['hidden', 'inert', 'aria-hidden'].find((k) => Object.hasOwn(e.attrs, k) && e.attrs[k] !== 'false');
        if (attr) bad(`the ${what} sits in a <${e.name}> with ${attr}`);
        const d = declarations(e.attrs.style || '').find(hides);
        if (d) bad(`the ${what} sits in a <${e.name}> styled ${d[0]}: ${d[1]}`);
      }
      for (const [file, css] of sheetsHere) {
        for (const [sel, , d] of cssRules(css)) {
          if (!d || !chain.some((e, k) => selectsAt(sel, chain, k))) continue;
          const msg = `${file}: CSS ${sel} { ${d[0]}: ${d[1]} } could hide the ${what}`;
          if (!hidden.has(msg)) { hidden.add(msg); errors.push(msg); }
        }
      }
      const key = JSON.stringify([chain, inline.filter(([n]) => n === 'style')]);
      if (!clashes.has(key)) clashes.set(key, colorClashes(sheetsHere, chain));
      for (const clash of clashes.get(key)) {
        const msg = `the ${what} ${clash}`;
        if (!hidden.has(msg)) { hidden.add(msg); bad(msg); }
      }
    }
  }
  if (files['assets/picks.js'] && files['assets/picks.json']) {
    for (const e of auditScriptCards(String(files['assets/picks.js']), String(files['assets/picks.json']), tags, images, commons)) errors.push(`assets/picks.js: ${e}`);
  }
  if (files['assets/santa.js']) {
    for (const e of auditSanta(String(files['assets/santa.js']), String(files['secret-santa/index.html'] || ''), own)) errors.push(`assets/santa.js: ${e}`);
  }
  return errors;
}

// Validates everything first and writes nothing unless the whole build is clean.
// imagesPath: a --images file, or null for a build with no Amazon images. now: the build time, for its age check.
// photosPath: the Commons photo manifest, or null for none.
export function build({ catalogDir, configPath, outDir, release = false, imagesPath = null, photosPath = null, now = new Date() }) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    return { errors: [`${configPath}: ${e.message}`], warnings: [], files: [] };
  }
  const catalog = loadCatalog(catalogDir);
  const errors = [
    ...validateConfig(config, { release }).map((e) => `${path.basename(configPath)}: ${e}`),
    ...catalog.errors,
    ...validateRows(catalog.rows, catalog.labels),
  ];
  const { images = null, errors: imageErrors = [] } = imagesPath ? loadImages(imagesPath, config.tags?.default, now) : {};
  const { commons = null, errors: commonsErrors = [] } = photosPath ? loadCommons(photosPath, catalog.rows, now) : {};
  errors.push(...imageErrors, ...commonsErrors);
  if (errors.length) return { errors, warnings: [], files: [] };

  const files = renderSite({ ...config, baseUrl: config.baseUrl.replace(/\/$/, '') }, catalog.rows, images, commons);
  const audit = auditFiles(files, config, images, commons).map((e) => `audit: ${e}`);
  if (release && audit.length) return { errors: audit, warnings: [], files: [] };

  if (fs.existsSync(outDir)) {
    const ours = fs.existsSync(path.join(outDir, BUILD_MARKER));
    if (!fs.statSync(outDir).isDirectory() || (fs.readdirSync(outDir).length && !ours)) {
      return { errors: [`${outDir} is not empty and holds no ${BUILD_MARKER} from an earlier build; refusing to clear it`], warnings: [], files: [] };
    }
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, BUILD_MARKER), ''); // first, so even a half-written build can be cleared
  const warnings = [...audit];
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    const size = Buffer.byteLength(content);
    if (rel.endsWith('.html') && size > 100 * 1024) warnings.push(`${rel} is ${Math.round(size / 1024)} KB, over the 100 KB page budget`);
  }
  return { errors: [], warnings, files: Object.keys(files), photos: catalog.rows.filter((r) => entryFor(images, r.asin) || entryFor(commons, r.asin)).length };
}

function main() {
  const { values } = parseArgs({
    options: {
      catalog: { type: 'string', default: path.join(ROOT, 'catalog') },
      config: { type: 'string', default: path.join(ROOT, 'site.config.json') },
      out: { type: 'string', default: path.join(ROOT, 'dist') },
      release: { type: 'boolean', default: false },
      images: { type: 'string' },
      photos: { type: 'string', default: path.join(ROOT, 'static', 'photos', 'commons.json') },
    },
  });
  const outDir = path.resolve(values.out);
  const result = build({
    catalogDir: path.resolve(values.catalog),
    configPath: path.resolve(values.config),
    outDir,
    release: values.release,
    imagesPath: values.images ? path.resolve(values.images) : null,
    photosPath: path.resolve(values.photos),
  });
  if (result.errors.length) {
    console.error(`Build failed with ${result.errors.length} error(s):\n${result.errors.map((e) => `  ${e}`).join('\n')}`);
    process.exit(1);
  }
  for (const w of result.warnings) console.warn(`warning: ${w}`);
  const pages = result.files.filter((f) => f.endsWith('.html')).length;
  console.log(`Built ${pages} pages (${result.files.length} files) into ${outDir}${values.release ? ' for release' : ''}${result.photos ? ` with photos on ${result.photos} picks` : ''}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
