#!/usr/bin/env node
// Builds the static gift-finder site: reads site.config.json and every catalog/*.json, validates them
// against Amazon's rules (no stored prices or images, plain /dp/ links), and writes HTML, CSS and JS to dist/.
// Usage: node build.mjs [--catalog <dir>] [--config <file>] [--out <dir>] [--release]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { renderSite } from './src/render.mjs';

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
const CLAIM_RE = /\b(?:lov(?:e|ed|es)|beloved|hits?|favou?rites?|best[- ]?sell\w*|best[- ](?:price|value)|top[- ]?rated|highly[- ]rated|top[- ]?sell\w*|popular\w*|everyone|perfect\w*|must[- ]?haves?|expert[- ]picked|hand[- ]picked|curated|deals?|steals?|bargains?|award[- ]?winn(?:ing|ers?)|[1-5](?:\.\d)?[- ]?stars?|(?:four|five)-stars?)\b|#\s*1\b|[\u2605\u2606\u2B50]|\bbest\b(?:[^.!?:;]|\.\d){0,40}\b(?:you can buy|money can buy|on the market)\b/i;
// Hype the design rules ban: no "!" and no "elevate".
const LOUD_RE = /!|\belevat(?:e|es|ed|ing)\b/i;
// Product names that hold a claim word as part of the name.
const NAMES_RE = /\bMonopoly Deal\b/g;
// Lines aimed at a child: "kids," or "Kids:" or "hey kids", "ask your parents", "show this to a grown-up", "you'll
// love". The site is for adult buyers, so a toy's copy never speaks to the reader at all.
const CHILD_RE = /\b(?:hey|calling all|attention)\s+(?:kids|boys|girls|kiddos?)\b|\b(?:kids|boys|girls|kiddos?)(?:\s*[,!:]|\s+-\s)|\b(?:ask|show|tell)\s+(?:(?:this|it)\s+to\s+)?(?:your|a)\s+(?:mom|mum|dad|parents?|grown[- ]?ups?|grandparents?)\b|\byou(?:'|\u2019)?ll\s+love\b/i;
const YOU_RE = /\b(?:you|your|yours|you'?(?:ll|re|ve|d)|you\u2019(?:ll|re|ve|d))\b/i;
const DAY_MS = 24 * 60 * 60 * 1000;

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
const attrsOf = (raw) => {
  const out = {};
  for (const [, k, a, b, c] of raw.matchAll(ATTR_RE)) {
    const key = k.toLowerCase();
    if (!Object.hasOwn(out, key)) out[key] = decode(a ?? b ?? c ?? '');
  }
  return out;
};
const classes = (a) => (a.class || '').split(/\s+/).filter(Boolean);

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
function auditScriptCards(js, json, tags) {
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
  const ALLOWED = new Set(['li', 'div', 'span', 'p', 'h3', 'a', 'svg', 'use']);
  const nodes = (n, out = []) => { if (n instanceof El) { out.push(n); n.children.forEach((c) => nodes(c, out)); } return out; };
  const textOf = (n) => (n instanceof El ? n.textContent + n.children.map(textOf).join('') : String(n));
  const check = (card, it) => {
    const all = nodes(card);
    const words = [textOf(card), ...all.flatMap((n) => Object.values(n.attrs))].join(' ');
    if (PRICE_RE.test(words)) flag('a script-drawn card shows "$" and a digit', `${it.a}: ${words.match(PRICE_RE)[0]}`);
    for (const n of all) {
      if (!ALLOWED.has(n.tag)) flag(`a script-drawn card has a <${n.tag}>`, it.a);
      if (n.tag === 'use' && !/^#g-[a-z]+$/.test(n.attrs.href || '')) flag('a script-drawn card uses an outside glyph', `${it.a}: ${n.attrs.href}`);
    }
    const links = all.filter((n) => n.tag === 'a');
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

// Audits the rendered files (dist-relative path -> content) against Amazon's rules and our own: no "$" and
// a digit in a card (server-drawn, script-drawn or added by CSS), no Amazon image, no em or en dash, no emoji,
// only tagged amazon.com/dp links, nothing loaded from or sent to another host, and both disclosures on every
// page, with no CSS or attribute that hides them. Returns error strings.
export function auditFiles(files, config) {
  const errors = [];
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
    if (DASH_RE.test(s)) bad('has an em or en dash');
    if (EMOJI_RE.test(s)) bad(`has an emoji (${s.match(EMOJI_RE)[0]})`);
    if (/media-amazon\.com|images-amazon\.com|ssl-images-amazon|amazon-adsystem/i.test(s)) bad('names an Amazon image or ad host');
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
      cards.push([m.index, close < 0 ? s.length : m.index + close]);
    }
    for (const [a, b] of cards) {
      const c = s.slice(a, b);
      const price = decode(c).match(PRICE_RE) || decode(c.replace(/<[^>]*>/g, '')).match(PRICE_RE);
      if (price) bad(`a card shows "$" and a digit: ${price[0]}`);
    }
    let buys = 0;
    const inline = []; // inline <style> and <script> bodies
    for (const m of s.matchAll(START_TAG_RE)) {
      const [t, rawName, raw] = m;
      const name = rawName.toLowerCase();
      const at = attrsOf(raw);
      if (name === 'style' || (name === 'script' && !at.src && !/json/i.test(at.type || ''))) {
        const close = s.toLowerCase().indexOf(`</${name}`, m.index + t.length);
        inline.push([name, s.slice(m.index + t.length, close < 0 ? s.length : close)]);
      }
      if (name === 'img' && /amazon/i.test(t)) bad(`has an Amazon <img>: ${t}`);
      if (name === 'meta' && /refresh/i.test(at['http-equiv'] || '')) bad(`has a meta refresh: ${t}`);
      if (name === 'base') bad(`has a <base> tag: ${t}`);
      const href = at.href ?? at['xlink:href'];
      if ((name === 'a' || name === 'area') && href !== undefined && foreign(href)) {
        buys++;
        const ok = href.match(BUY_RE);
        if (!ok || !tags.has(ok[1])) bad(`outbound link is not amazon.com/dp with a configured tag: ${href}`);
        if (at.rel !== REL || at.target !== '_blank') bad(`outbound link lacks rel="${REL}" target="_blank": ${t}`);
        if (!cards.some(([a, b]) => a < m.index && m.index < b)) bad(`outbound link sits outside a card the audit can read: ${t}`);
      }
      if (at.rel === 'canonical') continue;
      for (const k of ['src', 'srcset', 'poster', 'data', 'action', 'formaction', 'background', 'ping', ...(name === 'a' || name === 'area' ? [] : ['href', 'xlink:href'])]) {
        if (!Object.hasOwn(at, k)) continue;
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
    for (const e of auditScriptCards(String(files['assets/picks.js']), String(files['assets/picks.json']), tags)) errors.push(`assets/picks.js: ${e}`);
  }
  return errors;
}

// Validates everything first and writes nothing unless the whole build is clean.
export function build({ catalogDir, configPath, outDir, release = false }) {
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
  if (errors.length) return { errors, warnings: [], files: [] };

  const files = renderSite({ ...config, baseUrl: config.baseUrl.replace(/\/$/, '') }, catalog.rows);
  const audit = auditFiles(files, config).map((e) => `audit: ${e}`);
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
  return { errors: [], warnings, files: Object.keys(files) };
}

function main() {
  const { values } = parseArgs({
    options: {
      catalog: { type: 'string', default: path.join(ROOT, 'catalog') },
      config: { type: 'string', default: path.join(ROOT, 'site.config.json') },
      out: { type: 'string', default: path.join(ROOT, 'dist') },
      release: { type: 'boolean', default: false },
    },
  });
  const outDir = path.resolve(values.out);
  const result = build({
    catalogDir: path.resolve(values.catalog),
    configPath: path.resolve(values.config),
    outDir,
    release: values.release,
  });
  if (result.errors.length) {
    console.error(`Build failed with ${result.errors.length} error(s):\n${result.errors.map((e) => `  ${e}`).join('\n')}`);
    process.exit(1);
  }
  for (const w of result.warnings) console.warn(`warning: ${w}`);
  const pages = result.files.filter((f) => f.endsWith('.html')).length;
  console.log(`Built ${pages} pages (${result.files.length} files) into ${outDir}${values.release ? ' for release' : ''}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
