// Page templates. Input is a validated config and catalog; output is a map of dist-relative path to content.
// Every catalog string goes through esc(). Cards never show a price. They show our own glyphs, Amazon's photo
// only when the build is given a fresh --images file, or else a credited Wikimedia Commons photo we host.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { GLYPHS, glyphFor, sprite } from './glyphs.mjs';

const LANE_ORDER = ['gift-exchange', 'toys', 'kitchen'];
const AGES = Array.from({ length: 13 }, (_, i) => i);
const GUIDE_MIN = 3; // a toys age-and-budget guide page needs at least this many picks
const TODAY_POOL = 42;
// picks.js's photo lines, from the start marker line through the end marker line.
export const PHOTO_LINES_RE = /^[ \t]*\/\/ photos: start\b[^\n]*\n[\s\S]*?^[ \t]*\/\/ photos: end\b[^\n]*\n/m;
// picks.js's hosted photo lines, the same way, kept only when some card shows a Commons photo.
export const HOSTED_LINES_RE = /^[ \t]*\/\/ hosted photos: start\b[^\n]*\n[\s\S]*?^[ \t]*\/\/ hosted photos: end\b[^\n]*\n/m;
export const FOOTER_LINE = 'As an Amazon Associate we earn from qualifying purchases.';
export const AUDIENCE_LINE = 'This site is for adult gift shoppers';
export const STRIP_LINE = 'We earn a commission when you buy through our links.';
// Budget tile colors by band position. Gold and tangerine carry ink text; the rest carry white.
export const TONES = ['cranberry', 'tile-teal', 'plum', 'gold', 'evergreen', 'tangerine'];
const AGE_GROUPS = [[0, 2, 'Baby to 2'], [3, 4, 'Ages 3 to 4'], [5, 7, 'Ages 5 to 7'], [8, 12, 'Ages 8 to 12']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BARE = { anyone: 'anyone', everyone: 'everyone', family: 'family', mom: 'Mom', dad: 'Dad' };
const DISPLAY_FONT = 'bricolage-grotesque-latin.woff2';
const FONT_DIR = new URL('../static/fonts/', import.meta.url);
const ICON_DIR = new URL('../static/icons/', import.meta.url); // copied to the site root
const OG_DIR = new URL('../static/og/', import.meta.url); // 1200 x 630 share images, one per lane plus home (tools/share-image.html)
const STATIC_DIR = new URL('../static/', import.meta.url); // its <32 hex>.txt IndexNow key file goes to the site root
const PIN_DIR = new URL('../static/pins/', import.meta.url); // Pinterest pins: pins.json and one 1000 x 1500 PNG each (tools/pins/)
const PINS = JSON.parse(fs.readFileSync(new URL('pins.json', PIN_DIR), 'utf8')).pins;

export const LANES = {
  'gift-exchange': {
    name: 'Gift exchange',
    noun: 'Gift exchange ideas',
    finder: 'Secret Santa or a swap',
    h1: 'Gift exchange ideas by spending limit',
    intro: 'The limit is set and the whole group will see what you bring. Picks for Secret Santa, white elephant and office swaps, sorted by the limit your group agreed on.',
    desc: 'Gift exchange and Secret Santa ideas sorted by spending limit, so you can stay at the limit and still bring a gift people want.',
    best: 'gift exchange',
    glyph: 'gift',
    tiles: { 10: 'Stocking stuffers and office swaps', 15: 'Small gifts that still show intention', 20: 'The everyday swap limit', 25: 'A step up for friends', 30: 'Room for something cozy', 50: 'Family exchanges and close friends' },
    heads: ['Stay at the limit', 'Pick for anyone', 'Small and useful works at the office', 'White elephant', 'Check the delivery date'],
    guide: [
      'Start with the limit your group set. Coming in a little under is fine. Going over can leave others feeling they came up short.',
      'Pick something most people would use. In a swap you often do not know who will open your gift, so a broad pick beats a personal one.',
      'Useful and small tends to do well at work: something for the desk, the commute or the morning coffee.',
      'For white elephant, a little humor helps, but the gift people try to steal is usually the one they actually want.',
      'Check the delivery date on the Amazon listing before you order, so the gift arrives before the party.',
    ],
  },
  toys: {
    name: 'Toys',
    noun: 'Toys',
    finder: 'A kid',
    h1: 'Toys by budget and age',
    intro: 'A gift a kid will actually play with, and a parent will be glad to see. Picks for babies up to age 12, each with the ages it suits.',
    desc: 'Toy gift ideas for babies up to age 12, sorted by budget and by age, so the gift fits both the kid and what you want to spend.',
    best: 'toy',
    glyph: 'build',
    tiles: { 10: 'Party favors and stocking stuffers', 25: 'Birthday party gifts', 50: 'The big gift from you', 100: 'The main event' },
    heads: ['Go by age first', 'Match how they play', 'Open-ended toys last', 'Check what it needs', 'Ask the parent'],
    guide: [
      'Go by age first. Each pick lists the ages it suits, and toys made for older kids can have small parts that are not safe for children under 3.',
      'Think about how the child likes to play. Some like to build, some like to pretend and some need to move. The labels on each pick help you match.',
      'Open-ended toys tend to last. Blocks, art supplies and simple games get used in new ways as a child grows.',
      'Check what it needs before you buy: batteries, an app or an adult to help set it up. The Amazon listing says what comes in the box.',
      'If you are buying for someone else\'s child, a quick message to the parent about what they already have saves a duplicate.',
    ],
  },
  kitchen: {
    name: 'Kitchen',
    noun: 'Kitchen gifts',
    finder: 'Someone who cooks',
    h1: 'Kitchen gifts by budget',
    intro: 'Cooks already own the basics, which makes them hard to shop for. Picks for people who like to cook, bake or make a good cup of coffee.',
    desc: 'Kitchen gift ideas sorted by budget, for the cook who seems to have everything.',
    best: 'kitchen',
    glyph: 'cook',
    tiles: { 25: 'Tools a cook uses every day', 50: 'Upgrades they would not buy themselves', 100: 'The serious kit' },
    heads: ['Gift for what they make', 'Small upgrades over big machines', 'Everyday tools are safe picks', 'Read the care notes'],
    guide: [
      'Gift for what they already make. Someone who bakes every week will use a better tool for it more than a gadget for a dish they never cook.',
      'Small upgrades usually beat big machines. Counter space is short in most kitchens, so one good tool often wins over another appliance.',
      'Things used every day make safe picks when you are unsure: a good knife, a sturdy board or a set of towels.',
      'Read the care notes on the listing. Some pans and knives need hand washing, which not everyone wants.',
    ],
  },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const band = (b) => `Under $${b}`;
const words = (s) => s.replace(/-/g, ' '); // catalog slugs like food-and-drink read as words
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ageWords = (a) => (a === 0 ? 'babies' : `${a} year olds`);
const anAge = (a) => (a === 0 ? 'babies' : `${a === 8 || a === 11 ? 'an' : 'a'} ${a} year old`);
const covers = (it, a) => Array.isArray(it.ages) && it.ages[0] <= a && a <= it.ages[1];
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);
const cap = (s) => words(s).charAt(0).toUpperCase() + words(s).slice(1);
const icon = (n, cls = 'i') => `<svg class="${cls}" aria-hidden="true" focusable="false"><use href="#g-${n}"/></svg>`;
const toneOf = (l, b) => TONES[Object.keys(LANES[l].tiles).map(Number).indexOf(b)] || TONES[0];
const newest = (items) => items.reduce((m, it) => (it.checked_at > m ? it.checked_at : m), '');
const ymd = (iso) => iso.split('-').map(Number);
const longDate = (iso) => { const [y, m, d] = ymd(iso); return `${MONTHS[m - 1]} ${d}, ${y}`; };
const shortDate = (iso) => { const [, m, d] = ymd(iso); return `${MONTHS[m - 1].slice(0, 3)} ${d}`; };
const forWho = (r) => { const w = words(r); return `For ${BARE[w] ?? `${/^[aeiou]/.test(w) ? 'an' : 'a'} ${w}`}`; };
// The chip over a card's art: the age range for toys, else the first recipient ("For a coworker").
export const chipFor = (it) => (it.ages ? ageChip(it.ages) : it.recipients.length ? forWho(it.recipients[0]) : 'Gift idea');

export function ageChip([min, max]) {
  if (max >= 18) return min === 0 ? 'All ages' : `Ages ${min} and up`;
  if (min === max) return min === 0 ? 'Baby' : `Age ${min}`;
  return min === 0 ? `Baby to age ${max}` : `Ages ${min} to ${max}`;
}

// Amazon's photo as Amazon serves it, both sizes at their true widths; CSS fits it whole on white.
export const PHOTO_SIZES = '(max-width: 39.99rem) 6rem, 24rem';
const img = ({ medium: m, large: l, src, width, height }) => (src ? `<img src="${esc(src)}" width="${width}" height="${height}" alt="" decoding="async" loading="lazy">` : `<img src="${esc(m.url)}" srcset="${esc(m.url)} ${m.width}w, ${esc(l.url)} ${l.width}w" ` +
  `sizes="${PHOTO_SIZES}" width="${m.width}" height="${m.height}" alt="" decoding="async" loading="lazy">`);

// A pick: art panel (interest tint, pattern, glyph in a white disc; or a photo, linked like the pill), chip, eyebrow,
// title, blurb, Amazon pill. data-for and data-ages feed the filter pills. No price and no band, ever.
function card(it, tag, { hidden = false, rank = 0, photo = null } = {}) {
  const g = glyphFor(it.interests, it.lane, it.title);
  const eb = it.interests.length ? words(it.interests[0]) : '';
  const badge = rank ? `<span class="rank tone-${toneOf(it.lane, it.budget)}">${rank}</span>` : '';
  return `<li class="card" data-asin="${it.asin}" data-for="|${esc(it.recipients.join('|'))}|"${it.ages ? ` data-ages="${it.ages[0]}-${it.ages[1]}"` : ''}${hidden ? ' hidden' : ''}>` +
    (photo
      ? `<div class="art photo" aria-hidden="true"><a class="pic" href="https://www.amazon.com/dp/${it.asin}?tag=${tag}" data-asin="${it.asin}" rel="sponsored nofollow noopener" target="_blank" tabindex="-1">${img(photo)}</a>${badge}</div>`
      : `<div class="art k-${g}" aria-hidden="true"><span class="disc">${icon(g, 'glyph')}</span>${badge}</div>`) +
    `<div class="body"><span class="tag">${esc(chipFor(it))}</span>${eb ? `<p class="eb k-${g}">${esc(eb)}</p>` : ''}<h3>${esc(it.title)}</h3><p class="blurb">${esc(it.blurb)}</p>` +
    `<p class="foot"><span class="checked">Checked ${shortDate(it.checked_at)}${photo?.src ? ` · <a class="credit" href="/photo-credits/#p-${it.asin}">Photo credit</a>` : ''}</span><a class="buy" href="https://www.amazon.com/dp/${it.asin}?tag=${tag}" data-asin="${it.asin}" rel="sponsored nofollow noopener" target="_blank">` +
    `See it on Amazon<span class="vh">: ${esc(it.title)}, opens in a new tab</span>${icon('arrow')}</a></p></div></li>`;
}

function byBand(items) {
  const map = new Map();
  for (const it of [...items].sort((a, b) => a.budget - b.budget)) {
    if (!map.has(it.budget)) map.set(it.budget, []);
    map.get(it.budget).push(it);
  }
  return map;
}

function bandRow(bands, href, current) {
  return `<ul class="bands">${[...bands].map(([b, items]) =>
    `<li><a href="${href(b)}"${b === current ? ' aria-current="page"' : ''}><span>${band(b)}</span><span class="n">${plural(items.length, 'pick')}</span></a></li>`).join('')}</ul>`;
}

function ageRow(ages, href, current) {
  return `<ul class="bands ages">${ages.map((a) =>
    `<li><a href="${href(a)}"${a === current ? ' aria-current="page"' : ''}>${a === 0 ? 'Baby' : `Age ${a}`}</a></li>`).join('')}</ul>`;
}

// Structured data as a script block; "<" is escaped so catalog text can never close the script.
const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...o }).replace(/</g, '\\u003c')}</script>`;

// The visible trail plus its BreadcrumbList. base is the site's baseUrl; path is the current page's path.
function crumbs(links, current, base, path) {
  const trail = [...links, [path, current]].map(([href, name], i) => ({ '@type': 'ListItem', position: i + 1, name, item: base + href }));
  return `<nav class="crumbs" aria-label="Breadcrumb"><ol>${links.map(([href, label]) => `<li><a href="${href}">${esc(label)}</a></li>`).join('')}` +
    `<li><span aria-current="page">${esc(current)}</span></li></ol></nav>${ld({ '@type': 'BreadcrumbList', itemListElement: trail })}`;
}

// Picks a pool that rotates through every lane, so Today's picks mixes lanes.
function todayPool(byLane) {
  const queues = LANE_ORDER.map((l) => [...(byLane.get(l) || [])]);
  const pool = [];
  while (pool.length < TODAY_POOL && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && pool.length < TODAY_POOL) pool.push(q.shift());
  }
  return pool;
}

// Runs inline under Today's picks: shows 6 of the pool, chosen by a shuffle seeded with the local date.
export const TODAY_JS = "(()=>{const l=document.getElementById('today');if(!l)return;const c=[...l.children];" +
  "const d=new Date();const k=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');" +
  'let h=2166136261;for(const ch of k){h=Math.imul(h^ch.charCodeAt(0),16777619)}' +
  'const r=()=>{h^=h<<13;h^=h>>>17;h^=h<<5;return(h>>>0)/4294967296};' +
  'for(let i=c.length-1;i>0;i--){const j=Math.floor(r()*(i+1));const t=c[i];c[i]=c[j];c[j]=t}' +
  'c.forEach((e,i)=>{e.hidden=i>=6})})();';

function channelJs(tags) {
  const byChannel = Object.fromEntries(Object.entries(tags).filter(([c]) => c !== 'default'));
  return `// Swaps in the tracking ID for the channel a visitor came from (?ch=x, reddit, pinterest, tiktok or youtube,
// or the short rd, pin, tt or yt), at click time. The link stays a plain amazon.com/dp URL; only its tag changes.
(() => {
  const TAGS = ${JSON.stringify(byChannel)};
  const SHORT = { rd: 'reddit', pin: 'pinterest', tt: 'tiktok', yt: 'youtube' };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const known = (c) => has(TAGS, c);
  const q = new URLSearchParams(location.search).get('ch');
  let ch = has(SHORT, q) ? SHORT[q] : q;
  try {
    if (known(ch)) sessionStorage.setItem('gf-ch', ch);
    else ch = sessionStorage.getItem('gf-ch');
  } catch (e) {}
  if (!known(ch)) return;
  const swap = (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-asin]') : null;
    if (a) a.href = 'https://www.amazon.com/dp/' + a.dataset.asin + '?tag=' + TAGS[ch];
  };
  ['click', 'auxclick', 'contextmenu'].forEach((t) => document.addEventListener(t, swap, true));
})();
`;
}

// images: null, or the items of a fresh --images file (ASIN -> { medium, large }), checked by build.mjs.
// commons: null, or the checked Commons photo manifest (ASIN -> { src, width, height, credit fields, bytes }).
export function renderSite(site, rows, images = null, commons = null) {
  const tag = site.tags.default;
  const lanes = LANE_ORDER.filter((l) => rows.some((r) => r.lane === l));
  const byLane = new Map(lanes.map((l) => [l, rows.filter((r) => r.lane === l)]));
  const toys = byLane.get('toys') || [];
  const toyAges = AGES.filter((a) => toys.some((it) => covers(it, a)));
  const guideItems = (b, a) => toys.filter((it) => it.budget === b && covers(it, a));
  const hasGuide = (b, a) => guideItems(b, a).length >= GUIDE_MIN;
  const year = Number(newest(rows).slice(0, 4)) || new Date().getFullYear();

  const amazonOf = (it) => (images && Object.hasOwn(images, it.asin) ? images[it.asin] : null);
  // A fresh Amazon photo wins, then our hosted Commons photo, then the drawn tile.
  const ownOf = (it) => (!amazonOf(it) && commons && Object.hasOwn(commons, it.asin) ? commons[it.asin] : null);
  const photoOf = (it) => amazonOf(it) || ownOf(it);
  const credited = [...new Map(rows.filter(ownOf).map((r) => [r.asin, r])).values()];
  const css = fs.readFileSync(new URL('./site.css', import.meta.url), 'utf8') + (images || credited.length ? fs.readFileSync(new URL('./photos.css', import.meta.url), 'utf8') : '');
  // Without photos the build drops picks.js's photo lines, so the file is the same as before they were added.
  const pickSrc = fs.readFileSync(new URL('./picks.js', import.meta.url), 'utf8');
  const pickJs = [[images, PHOTO_LINES_RE], [credited.length, HOSTED_LINES_RE]].reduce((js, [keep, re]) => (keep ? js : js.replace(re, '')), pickSrc);
  const uiJs = fs.readFileSync(new URL('./ui.js', import.meta.url), 'utf8');
  const santaJs = fs.readFileSync(new URL('./santa.js', import.meta.url), 'utf8');
  const santa = lanes.includes('gift-exchange'); // the Secret Santa draw rides on the gift-exchange bands
  const siteJs = channelJs(site.tags);
  const picksJson = JSON.stringify({
    tag,
    lanes: lanes.map((l) => ({ id: l, label: LANES[l].finder, noun: LANES[l].noun })),
    items: rows.map((r) => ({
      a: r.asin, t: r.title, d: r.blurb, l: r.lane, b: r.budget, g: r.ages,
      c: chipFor(r), k: shortDate(r.checked_at), i: r.interests, r: r.recipients, y: glyphFor(r.interests, r.lane, r.title),
      ...(amazonOf(r) ? { p: amazonOf(r) } : ownOf(r) ? { o: { src: ownOf(r).src, width: ownOf(r).width, height: ownOf(r).height } } : {}),
    })),
  });
  const asset = {
    css: `/assets/site.css?v=${hash(css)}`,
    site: `/assets/site.js?v=${hash(siteJs)}`,
    ui: `/assets/ui.js?v=${hash(uiJs)}`,
    picks: `/assets/picks.js?v=${hash(pickJs)}`,
    json: `/assets/picks.json?v=${hash(picksJson)}`,
    santa: `/assets/santa.js?v=${hash(santaJs)}`,
  };
  const picksScript = `\n<script src="${asset.picks}" defer></script>`;
  const list = (items, cls = '') => `<ul class="picks${cls ? ` ${cls}` : ''}">${items.map((it) => card(it, tag, { photo: photoOf(it) })).join('')}</ul>`;
  const navItems = [...lanes.map((l) => [`/${l}/`, LANES[l].name, l]), ['/finder/', 'Gift finder', 'finder'], [`/${lanes[0]}/best/`, 'Best gifts', 'best']];
  const [w1, ...wRest] = site.name.split(' ');
  const brand = `<a class="brand" href="/"><span class="mark">${icon('bow')}</span><span class="word">${esc(w1)}${wRest.length ? ` <b>${esc(wRest.join(' '))}</b>` : ''}</span></a>`;

  // Shared blocks
  const head = ({ c = '', pill = '', h1, lede = '', st = '', extra = '', hero = false }) =>
    `<div class="${hero ? 'hero hero-sm' : 'page-head'}"><div class="wrap">${c}${pill ? `<div class="head-row">${pill}<h1>${h1}</h1></div>` : `<h1>${h1}</h1>`}` +
    `${lede ? `<p class="lede">${lede}</p>` : ''}${st}${extra}</div></div>`;
  const zone = (cls, inner) => `<div class="zone${cls ? ` ${cls}` : ''}"><div class="wrap">${inner}</div></div>`;
  const stats = (items, l) => `<ul class="stats"><li>${icon('list')}${plural(items.length, 'pick')}</li>` +
    `<li>${icon('check')}Checked ${shortDate(newest(items))}</li><li>${icon(LANES[l].glyph)}${LANES[l].name}</li></ul>`;
  const tiles = (l, bands, current) => `<ul class="tiles">${[...bands].map(([b, its]) =>
    `<li><a class="tile tone-${toneOf(l, b)}" href="/${l}/under-${b}/"${b === current ? ' aria-current="page"' : ''}>` +
    `<span class="t-eb">Under</span> <span class="t-price">$${b}</span> <span class="t-line">${esc(LANES[l].tiles[b] || '')}</span> ` +
    `<span class="t-n">${plural(its.length, 'pick')}${icon('arrow')}</span>${icon('bow', 't-bow')}</a></li>`).join('')}</ul>`;
  const filters = (items, l) => {
    const opts = l === 'toys'
      ? AGE_GROUPS.map(([lo, hi, label]) => [label, `a:${lo}-${hi}`, items.filter((it) => it.ages && it.ages[0] <= hi && lo <= it.ages[1]).length])
      : [...new Set(items.flatMap((it) => it.recipients))].map((r) => [cap(r), `r:${r}`, items.filter((it) => it.recipients.includes(r)).length])
        .sort((x, y) => y[2] - x[2] || x[0].localeCompare(y[0]));
    const shown = opts.filter((o) => o[2] > 0);
    if (shown.length < 2) return '';
    const pill = ([label, f, n], on) => `<button type="button" class="fpill" data-f="${esc(f)}" aria-pressed="${on}">${esc(label)} <span>${n}</span></button>`;
    return `<div class="filters" role="group" aria-label="Filter picks"><span class="f-label">${l === 'toys' ? 'Ages' : 'For'}:</span>` +
      `${pill(['All', '', items.length], true)}${shown.map((o) => pill(o, false)).join('')}<p class="vh" role="status"></p></div>`;
  };
  const santaLink = `<p class="links"><a href="/secret-santa/">Drawing names? Use our free Secret Santa draw${icon('arrow')}</a></p>`;
  const shareRow = (path) => '<div class="share"><p>Running the exchange? Send everyone this page so the whole group shops the same limit.</p>' +
    `<button type="button" class="btn btn-outline copy-link" data-url="${esc(site.baseUrl + path)}" hidden>Copy the link</button><span class="copy-status" role="status"></span></div>${santaLink}`;
  const searchBlock = `<form class="search" role="search" action="/search/" method="get"><label class="vh" for="q">Gift name</label>${icon('search')}` +
    `<input id="q" name="q" type="search" minlength="3" required autocomplete="off" placeholder="Try a mug, a puzzle or a knife" data-src="${asset.json}"></form>` +
    '<p id="search-status" class="helper" role="status"></p><ul class="picks" id="results"></ul>';
  const browse = `<ul class="pill-links">${lanes.map((l) => `<li><a href="/${l}/">${LANES[l].name}</a></li>`).join('')}<li><a href="/finder/">Gift finder</a></li></ul>`;

  const files = {};
  const indexed = [];
  function page(path, { title, desc, body, nav = null, noindex = false, allGlyphs = false, scripts = '', meta = '' }) {
    const url = site.baseUrl + path;
    const full = path === '/' ? title : `${title} | ${site.name}`;
    const og = LANE_ORDER.find((l) => path.startsWith(`/${l}/`)) || 'home';
    const ogAlt = og === 'home' ? `${site.name}: gift pressure, handled.` : `${site.name}: ${LANES[og].h1.toLowerCase()}.`;
    const navHtml = navItems.map(([href, label, key]) =>
      `<li><a href="${href}"${key === nav ? ` aria-current="${href === path ? 'page' : 'true'}"` : ''}>${label}</a></li>`).join('');
    const pin = PINS.find((p) => new URL(p.link).pathname === path);
    // Pinterest's own save page, as a plain link: no Pinterest script runs on our pages.
    const pinHref = pin && `https://www.pinterest.com/pin/create/button/?url=${encodeURIComponent(pin.link)}&media=${encodeURIComponent(`${site.baseUrl}/pins/${pin.id}.png`)}&description=${encodeURIComponent(pin.description)}`;
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${meta}<title>${esc(full)}</title>
<meta name="description" content="${esc(desc)}">
${path === '/' && site.pinterestDomainVerify ? `<meta name="p:domain_verify" content="${esc(site.pinterestDomainVerify)}">
` : ''}${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(url)}">\n<meta property="og:url" content="${esc(url)}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${site.baseUrl}/og/${og}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(ogAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#FFFBF5">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/${DISPLAY_FONT}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset.css}">
<script>document.documentElement.className='js'</script>
<script src="${asset.site}" defer></script>
<script src="${asset.ui}" defer></script>${scripts}
</head>
<body>
<!--sprite--><a class="skip" href="#main">Skip to content</a>
<div class="strip"><div class="wrap"><span>${STRIP_LINE}</span> <a href="/about/">How this works</a></div></div>
<header class="site"><div class="wrap bar">
${brand}
<nav aria-label="Main"><ul>${navHtml}</ul></nav>
<a class="cta-pill" href="/#today-picks">${icon('spark')}Today's picks</a>
</div></header>
<main id="main">
${body}${pin ? `\n<div class="wrap pin-save"><a href="${esc(pinHref)}" target="_blank" rel="noopener">Save to Pinterest<span class="vh">, opens in a new tab</span></a></div>` : ''}
</main>
<footer class="site"><div class="wrap">
<div class="f-top">${brand}<ul class="f-links">${lanes.map((l) => `<li><a href="/${l}/">${LANES[l].name}</a></li>`).join('')}<li><a href="/finder/">Gift finder</a></li>${santa ? '<li><a href="/secret-santa/">Secret Santa draw</a></li>' : ''}<li><a href="/search/">Search</a></li><li><a href="/about/">About</a></li></ul></div>
<p>${FOOTER_LINE}</p>
<p>Amazon sets every price and it can change, so check the listing before you buy.</p>
<p class="f-small">&copy; ${year} ${esc(site.name)}</p>
</div></footer>
</body>
</html>
`;
    const used = allGlyphs ? Object.keys(GLYPHS) : [...new Set([...html.matchAll(/href="#g-([a-z]+)"/g)].map((m) => m[1]))];
    files[path === '/404.html' ? '404.html' : `${path.slice(1)}index.html`] = html.replace('<!--sprite-->', () => sprite(used));
    if (!noindex) indexed.push(url);
  }

  // Home
  const lanePanel = (l) => {
    const info = LANES[l];
    const items = byLane.get(l);
    return `<div class="lane" id="lane-${l}" role="tabpanel" aria-labelledby="tab-${l}"><h3 class="lane-h">${icon(info.glyph)}${info.name}</h3>${tiles(l, byBand(items))}` +
      `<div class="lane-more">${l === 'toys' ? `<p class="row-label">By age</p>${ageRow(toyAges, (a) => `/toys/age-${a}/`)}` : ''}` +
      `<p class="links"><a href="/${l}/best/">The best ${info.best} gifts of ${year}${icon('arrow')}</a><a href="/${l}/">All ${plural(items.length, 'pick')}${icon('arrow')}</a></p></div></div>`;
  };
  const pool = todayPool(byLane);
  const banner = (id, eyebrow, h2, line, href, label, extra = '') =>
    `<section class="banner" aria-labelledby="${id}">${icon('bow', 'deco')}<div class="banner-copy"><p class="eyebrow">${eyebrow}</p><h2 id="${id}">${h2}</h2><p>${line}</p>${extra}</div>` +
    `<a class="btn btn-gold" href="${href}">${label}${icon('arrow')}</a></section>`;
  page('/', {
    title: `${site.name}: gift ideas by budget, without the pressure`, allGlyphs: true, scripts: picksScript,
    desc: 'Gift ideas sorted by budget for gift exchanges, kids and home cooks: a short list for every limit that takes the pressure off picking.',
    body: `<div class="hero"><div class="wrap">
<p class="pill-eb">${icon('bow')}Gift exchanges · Toys · Kitchen</p>
<h1>Gift pressure, <span class="hl">handled</span>.</h1>
<p class="lede">The limit, the deadline, the hope that it lands. Pick a price and see a short list of gifts worth giving.</p>
<p class="actions"><a class="btn btn-primary" href="#today-picks">${icon('spark')}Today's picks</a><a class="btn btn-outline" href="/finder/">Take the gift finder${icon('arrow')}</a></p>
<div class="hero-art" aria-hidden="true">${['cranberry g1', 'gold g2', 'tile-teal g3'].map((c) => `<span class="gift tone-${c}">${icon('bow')}</span>`).join('')}</div>
</div></div>
<div class="zone shop"><div class="wrap"><section aria-labelledby="h-shop"><h2 id="h-shop" class="vh">Shop by budget</h2>
${lanes.length > 1 ? `<div class="tabs" role="tablist" aria-label="Gift lanes">${lanes.map((l, i) => `<button type="button" class="tab" role="tab" id="tab-${l}" aria-controls="lane-${l}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${icon(LANES[l].glyph)}${LANES[l].name}</button>`).join('')}</div>` : ''}
${lanes.map(lanePanel).join('\n')}</section></div></div>
${zone('alt', `<section class="today" id="today-picks" aria-labelledby="h-today"><div class="today-head"><div>
<p class="pill-eb on-dark">${icon('spark')}Changes daily</p><h2 id="h-today">Today's picks</h2>
<p class="lede">No time to browse? Six gifts from across the site, with a new set every day at midnight.</p></div>
<div class="countdown" aria-hidden="true"><span class="cd-l">New picks in</span><span class="cd">00</span><span class="cd">00</span><span class="cd">00</span></div><p class="vh" id="cd-text"></p></div>
<ul class="picks" id="today">${pool.map((it, i) => card(it, tag, { hidden: i >= 6, photo: photoOf(it) })).join('')}</ul><script>${TODAY_JS}</script></section>`)}
${zone('white', `<section class="find find-home" aria-labelledby="h-search"><h2 id="h-search">Find a gift by name</h2>${searchBlock}</section>`)}
${zone('banners', banner('h-list', 'The full list', `The best gifts of ${year}, by lane and budget`,
    'A top 10 for each lane, a quick answer for every budget and a short guide for when you need to get it right.', `/${lanes[0]}/best/`, 'See the list',
    lanes.length > 1 ? `<p class="also">Also: ${lanes.slice(1).map((l) => `<a href="/${l}/best/">${LANES[l].name}</a>`).join(' · ')}</p>` : '') +
  banner('h-fb', 'Gift finder', 'Stuck on what to get? Answer three questions.', 'Who it is for, your budget and what they like. You get up to six picks.', '/finder/', 'Start the finder'))}`,
  });

  for (const l of lanes) {
    const info = LANES[l];
    const items = byLane.get(l);
    const bands = byBand(items);
    const noun = info.noun.toLowerCase();
    const bandHref = (b) => `/${l}/under-${b}/`;
    const flagged = items.filter((it) => it.top === true);
    const top = (flagged.length ? flagged : items).slice(0, 10);
    const bestTitle = `The best ${info.best} gifts of ${year}`;

    page(`/${l}/`, {
      title: info.h1, desc: info.desc, nav: l,
      body: head({ c: crumbs([['/', 'Home']], info.name, site.baseUrl, `/${l}/`), h1: info.h1, lede: info.intro, st: stats(items, l),
        extra: l === 'gift-exchange' ? `<p class="share-note">Running the exchange? Pick the limit below, then send the group that page.</p>${santaLink}` : '' }) +
        zone('', `<section class="bud" aria-labelledby="h-budgets"><h2 id="h-budgets" class="sec-title">Pick a budget</h2>${tiles(l, bands)}` +
          `${l === 'toys' ? `<p class="row-label">By age</p>${ageRow(toyAges, (a) => `/toys/age-${a}/`)}` : ''}` +
          `<p class="links"><a href="/${l}/best/">${bestTitle}${icon('arrow')}</a></p></section>`) +
        [...bands].map(([b, its], i) => zone(i % 2 ? '' : 'alt', `<section aria-labelledby="h-${b}"><div class="sec-head"><div><h2 id="h-${b}">${band(b)}</h2><p>${esc(info.tiles[b] || '')}</p></div>` +
          `<a class="more-link" href="${bandHref(b)}">See all ${plural(its.length, 'pick')} ${band(b).toLowerCase()}${icon('arrow')}</a></div>${list(its.slice(0, 6), 'fit3')}</section>`)).join('\n'),
    });

    const tops = [...bands].map(([b, its]) => [b, flagged.find((it) => it.budget === b) || its[0]]);
    const toc = [['quick', 'Quick answer'], ['glance', 'At a glance'], ['top', `Our top ${top.length}`], ['guide', 'How to choose'], ['budgets', 'Browse by budget']];
    page(`/${l}/best/`, {
      title: bestTitle, nav: 'best',
      desc: `Our top ${top.length} ${noun}, plus a short guide to choosing well.`,
      body: zone('best', `<div class="best-grid"><div class="best-main">${crumbs([['/', 'Home'], [`/${l}/`, info.name]], 'Best gifts', site.baseUrl, `/${l}/best/`)}
<p class="eyebrow updated">Updated ${longDate(newest(items))}</p><h1>${bestTitle}</h1>
<p class="lede">The ones we would reach for first when the pressure is on, across every budget.</p>
<p class="fine">${FOOTER_LINE} <a href="/about/">How we pick</a></p>
<section class="callout" id="quick" aria-labelledby="h-quick"><h2 id="h-quick">Quick answer</h2><ul>${tops.map(([b, it]) => `<li><a href="${bandHref(b)}">${band(b)}</a>: ${esc(it.title)}</li>`).join('')}</ul></section>
<section id="glance" aria-labelledby="h-glance"><h2 id="h-glance">At a glance</h2><div class="frame"><table class="glance"><thead><tr><th scope="col">Budget</th><th scope="col">Good for</th><th scope="col">Top pick</th><th scope="col">Picks</th></tr></thead><tbody>` +
  tops.map(([b, it]) => `<tr><th scope="row" data-l="Budget"><a href="${bandHref(b)}">${band(b)}</a></th><td data-l="Good for">${esc(info.tiles[b] || '')}</td><td data-l="Top pick">${esc(it.title)}</td><td data-l="Picks">${bands.get(b).length}</td></tr>`).join('') +
  `</tbody></table></div></section>
<section id="top" aria-labelledby="h-top"><h2 id="h-top">Our top ${top.length}</h2><div class="ranked"><ol class="picks">${top.map((it, i) => card(it, tag, { rank: i + 1, photo: photoOf(it) })).join('')}</ol></div>` +
  ld({ '@type': 'ItemList', name: bestTitle, numberOfItems: top.length, itemListElement: top.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.title, url: `https://www.amazon.com/dp/${it.asin}?tag=${tag}` })) }) + `</section>
<section id="guide" class="prose" aria-labelledby="h-guide"><h2 id="h-guide">How to choose</h2>${info.guide.map((p, i) => `${info.heads[i] ? `<h3>${esc(info.heads[i])}</h3>` : ''}<p>${esc(p)}</p>`).join('')}</section>
<section id="budgets" class="bud" aria-labelledby="h-bands"><h2 id="h-bands">Browse by budget</h2>${tiles(l, bands)}</section>
</div><aside class="toc" aria-labelledby="h-toc"><div class="toc-box"><p class="eyebrow" id="h-toc">On this page</p><ol>${toc.map(([id, label]) => `<li><a href="#${id}">${label}</a></li>`).join('')}</ol></div></aside></div>`),
    });

    for (const [b, its] of bands) {
      const guides = l === 'toys' ? toyAges.filter((a) => hasGuide(b, a)) : [];
      page(bandHref(b), {
        title: `${info.noun} under $${b}`,
        desc: `${plural(its.length, 'pick')} for ${noun} under $${b}, each linked to its Amazon page.`, nav: l,
        body: head({
          c: crumbs([['/', 'Home'], [`/${l}/`, info.name]], band(b), site.baseUrl, bandHref(b)), pill: `<span class="bpill tone-${toneOf(l, b)}">${band(b)}</span>`,
          h1: esc(info.tiles[b] || `${info.noun} under $${b}`), lede: `${info.noun} under $${b}. Amazon sets the price, so check it on the listing before you buy.`,
          st: stats(its, l), extra: (guides.length ? `<p class="row-label">By age</p>${ageRow(guides, (a) => `/toys/under-${b}/age-${a}/`)}` : '') +
            (l === 'gift-exchange' ? shareRow(bandHref(b)) : ''),
        }) +
          zone('alt', `<section aria-labelledby="h-picks"><h2 id="h-picks" class="vh">Picks</h2>${filters(its, l)}${list(its, 'fit4')}</section>`) +
          zone('', `<section class="bud" aria-labelledby="h-other"><h2 id="h-other" class="sec-title">Other budgets</h2>${tiles(l, bands, b)}</section>`),
      });
    }
  }

  for (const a of toyAges) {
    const its = toys.filter((it) => covers(it, a));
    const bands = byBand(its);
    page(`/toys/age-${a}/`, {
      title: `Toys for ${ageWords(a)}`,
      desc: `${plural(its.length, 'toy')} picked for ${anAge(a)}, sorted by budget.`, nav: 'toys',
      body: head({ c: crumbs([['/', 'Home'], ['/toys/', 'Toys']], a === 0 ? 'Baby' : `Age ${a}`, site.baseUrl, `/toys/age-${a}/`), h1: `Toys for ${ageWords(a)}`,
        lede: `${plural(its.length, 'pick')} that suit ${anAge(a)}, sorted by budget.`, st: stats(its, 'toys') }) +
        [...bands].map(([b, bi], i) => zone(i % 2 ? '' : 'alt', `<section aria-labelledby="h-${b}"><div class="sec-head"><div><h2 id="h-${b}">${band(b)}</h2><p>${esc(LANES.toys.tiles[b] || '')}</p></div>` +
          `${hasGuide(b, a) ? `<a class="more-link" href="/toys/under-${b}/age-${a}/">Toys under $${b} for ${ageWords(a)}${icon('arrow')}</a>` : ''}</div>${list(bi, 'fit4')}</section>`)).join('\n') +
        zone(bands.size % 2 ? '' : 'alt', `<section aria-labelledby="h-ages"><h2 id="h-ages" class="sec-title">Other ages</h2>${ageRow(toyAges, (x) => `/toys/age-${x}/`, a)}</section>`),
    });
    for (const b of bands.keys()) {
      if (!hasGuide(b, a)) continue;
      const gi = guideItems(b, a);
      const sameAge = new Map([...bands].filter(([x]) => hasGuide(x, a)).map(([x]) => [x, guideItems(x, a)]));
      page(`/toys/under-${b}/age-${a}/`, {
        title: `Toys under $${b} for ${ageWords(a)}`,
        desc: `${plural(gi.length, 'toy')} under $${b} picked for ${anAge(a)}, each linked to its Amazon page.`, nav: 'toys',
        body: head({ c: crumbs([['/', 'Home'], ['/toys/', 'Toys'], [`/toys/under-${b}/`, band(b)]], a === 0 ? 'Baby' : `Age ${a}`, site.baseUrl, `/toys/under-${b}/age-${a}/`),
          pill: `<span class="bpill tone-${toneOf('toys', b)}">${band(b)}</span>`, h1: `Toys for ${ageWords(a)}`,
          lede: `${plural(gi.length, 'pick')} under $${b} that suit ${anAge(a)}. Amazon sets the price, so check it on the listing before you buy.`, st: stats(gi, 'toys') }) +
          zone('alt', `<section aria-labelledby="h-picks"><h2 id="h-picks" class="vh">Picks</h2>${list(gi, 'fit4')}</section>`) +
          zone('', `<section aria-labelledby="h-other"><h2 id="h-other" class="sec-title">Same age, other budgets</h2>${bandRow(sameAge, (x) => `/toys/under-${x}/age-${a}/`, b)}
<p class="links"><a href="/toys/age-${a}/">All toys for ${ageWords(a)}${icon('arrow')}</a></p></section>`),
      });
    }
  }

  page('/finder/', {
    title: 'Gift finder', nav: 'finder', allGlyphs: true, scripts: picksScript,
    desc: 'Answer three questions about who the gift is for and get up to six picks.',
    body: head({ c: crumbs([['/', 'Home']], 'Gift finder', site.baseUrl, '/finder/'), h1: 'Gift finder', lede: 'Stuck? Three questions, then up to six picks.' }) +
      zone('alt', `<div id="finder" class="finder" data-src="${asset.json}"><p class="status" role="status">Getting the picks ready.</p></div>
<noscript><p>The finder needs JavaScript. You can browse by budget instead.</p>${browse}</noscript>`),
  });

  if (santa) {
    // The draw and its reveal page. The bands come from the catalog; the reveal page holds six picks for each band,
    // hidden, and shows the link's band after the tap, so it asks no server for anything that carries a name.
    const bands = byBand(byLane.get('gift-exchange'));
    const santaScript = `\n<script src="${asset.santa}" defer></script>`;
    const bandList = [...bands.keys()].join(' ');
    const santaMeta = '<meta name="format-detection" content="telephone=no">\n';
    page('/secret-santa/', {
      title: 'Secret Santa name draw with private links', nav: 'gift-exchange', scripts: santaScript, meta: santaMeta,
      desc: 'A free Secret Santa name draw. Type the names, pick the spending limit, and send each person a private link to their match and gift ideas at that limit.',
      body: head({ c: crumbs([['/', 'Home'], ['/gift-exchange/', 'Gift exchange']], 'Secret Santa draw', site.baseUrl, '/secret-santa/'), h1: 'Draw names for Secret Santa',
        lede: 'Type the names and the limit. Each person gets a private link that shows only their match and gift ideas at the limit, so nobody has to post a thing. Names stay inside the links, and our site never receives or stores them.' }) +
        zone('alt', `<div id="santa" class="santa" data-bands="${bandList}"><form id="santa-form" novalidate>
<label for="santa-names">Names, one per line</label><p class="helper" id="santa-names-help">3 to 40 people. Each name has to be different, so add a last initial for two people with the same name.</p>
<textarea id="santa-names" rows="8" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="Avery&#10;Jordan&#10;Sam" aria-describedby="santa-names-help santa-names-err"></textarea><p class="field-err" id="santa-names-err"></p>
<label for="santa-limit">Spending limit</label><select id="santa-limit" aria-describedby="santa-limit-err"><option value="">Pick a limit</option>${[...bands.keys()].map((b) => `<option value="${b}">$${b}</option>`).join('')}</select><p class="field-err" id="santa-limit-err"></p>
<button type="submit" id="santa-draw" class="btn btn-primary">Draw names</button></form><div id="santa-out" class="santa-out"></div></div>
<noscript><p>The draw needs JavaScript. Nothing typed here leaves this page.</p></noscript>`),
    });
    page('/secret-santa/reveal/', {
      title: 'Your Secret Santa match', nav: 'gift-exchange', noindex: true, scripts: santaScript, meta: santaMeta,
      desc: 'See who you drew for Secret Santa, and gift ideas at your group\'s limit.',
      body: head({ h1: 'Your Secret Santa match', lede: 'Your organizer drew the names here. This link is for you alone. Our site never receives or stores the names in it.' }) +
        zone('alt', `<div id="reveal" class="santa" data-bands="${bandList}"><p class="status">Opening your link.</p></div>
<noscript><p>This page needs JavaScript to show your match.</p></noscript>`) +
        [...bands].map(([b, its]) => `<div class="zone" id="santa-b${b}" hidden><div class="wrap"><section aria-labelledby="h-${b}"><div class="sec-head"><div><h2 id="h-${b}">Gift ideas ${band(b).toLowerCase()}</h2>` +
          `<p>${esc(LANES['gift-exchange'].tiles[b] || '')}</p></div><a class="more-link" href="/gift-exchange/under-${b}/">See all ${plural(its.length, 'pick')} ${band(b).toLowerCase()}${icon('arrow')}</a></div>` +
          `${list(its.slice(0, 6), 'fit3')}<p class="links"><a href="/secret-santa/">Start your own draw${icon('arrow')}</a></p></section></div></div>`).join('\n'),
    });
  }

  page('/search/', {
    title: 'Search gifts by name', noindex: true, allGlyphs: true, scripts: picksScript,
    desc: 'Search every pick on the site by name.',
    body: head({ c: crumbs([['/', 'Home']], 'Search', site.baseUrl, '/search/'), h1: 'Search gifts by name',
      lede: `Search all ${plural(new Set(rows.map((r) => r.asin)).size, 'pick')} by name.` }) +
      zone('alt', `<section class="find" aria-label="Search">${searchBlock}</section>
<noscript><p>Search needs JavaScript. You can browse by budget instead.</p>${browse}</noscript>`),
  });

  page('/about/', {
    title: 'How we pick and how we earn',
    desc: 'Why this site exists, who it is for, how we choose each gift, how the budgets work and how the site earns money.',
    body: head({ hero: true, c: crumbs([['/', 'Home']], 'About', site.baseUrl, '/about/'), h1: 'How we pick and how we earn' }) + zone('', `<div class="prose">
<section aria-labelledby="h-why"><h2 id="h-why">Why we made this</h2>
<p>Gifts come with pressure: a limit the group agreed on, a date that will not move, and the hope that it shows you thought about them. This site takes some of that off. Each budget gets a short list we chose ourselves, so you can pick with confidence and get back to everything else.</p></section>
<section aria-labelledby="h-who"><h2 id="h-who">Who this site is for</h2>
<p>${AUDIENCE_LINE}: parents, relatives, coworkers and anyone running a gift exchange. It is not meant for children under 13, and it has no accounts, games or sign-ups.</p></section>
<section aria-labelledby="h-pick"><h2 id="h-pick">How we pick</h2>
<p>We chose every gift here ourselves and wrote each note in our own words. Each pick names who it suits: the ages for a toy, and for the rest a person, a group or a household, such as a coworker, family or a new home.</p></section>
<section aria-labelledby="h-budget"><h2 id="h-budget">How the budgets work</h2>
<p>Each gift sits in a budget by the price we saw when we checked it. For most picks that was the price on Amazon. For some it was the price at another store, such as Walmart, Kroger or Best Buy, at the maker's own shop, or in an article or price tracker that listed it. Some sit one band up, because we round up when a price is close to a band's limit or briefly marked down.</p>
<p>Amazon sets the price and it can change at any time, so the price on the Amazon listing is the one that counts.</p>
<p>${images ? `We do not show a price for any gift. Product photos come from Amazon${credited.length ? ', or from Wikimedia Commons where <a href="/photo-credits/">credited</a>' : ''}.`
    : `We do not show a price or an Amazon photo for any gift.${credited.length ? ' Some gifts show a photo from Wikimedia Commons, used under its free license and credited on the <a href="/photo-credits/">Photo credits page</a>.' : ''}`} Each link opens the product's own page on amazon.com.</p></section>
<section aria-labelledby="h-earn"><h2 id="h-earn">How this site earns money</h2>
<p>${FOOTER_LINE} Every Amazon link here carries our Associates tag, so Amazon may pay us a commission when you buy through one. You pay the same price either way.</p>
<p>A link shared on X, Reddit, Pinterest, TikTok or YouTube may carry a tag for that channel, so we can see which places send shoppers. Amazon's reports show us totals, not who you are.</p></section>
<section aria-labelledby="h-privacy"><h2 id="h-privacy">Privacy</h2>
<p>This site sets no cookies and has no accounts. If you arrive from a link marked for X, Reddit, Pinterest, TikTok or YouTube, this browser tab remembers that until you close it, so the right tag goes on your Amazon link.${images ? ' Product photos load from Amazon\'s image servers, so your browser asks Amazon for them when a page opens.' : ''}</p></section>
<p class="actions"><a class="btn btn-primary" href="/">See gifts by budget${icon('arrow')}</a></p></div>`),
  });

  if (credited.length) {
    page('/photo-credits/', {
      title: 'Photo credits',
      desc: 'Where each gift photo on this site comes from, who took it and the free license it is used under.',
      body: head({ hero: true, c: crumbs([['/', 'Home'], ['/about/', 'About']], 'Photo credits', site.baseUrl, '/photo-credits/'), h1: 'Photo credits',
        lede: 'These photos come from Wikimedia Commons. Each one is used under the free license named with it.' }) +
        zone('', `<ol class="prose credits">${credited.map((r) => {
          const e = ownOf(r);
          const license = e.license_url ? `licensed under <a href="${esc(e.license_url)}">${esc(e.license)}</a>` : 'in the public domain';
          return `<li id="p-${r.asin}"><h2>${esc(r.title)}</h2><p><a href="${esc(e.source_url)}">${esc(e.title)}</a> by ${esc(e.author)}, ${license}. Changes: ${esc(e.changes)}.</p></li>`;
        }).join('')}</ol>`),
    });
  }

  page('/404.html', {
    title: 'Page not found', noindex: true,
    desc: 'This page is not here. Browse gift ideas by budget instead.',
    body: head({ hero: true, h1: 'This page is not here.', lede: 'The link may be old or mistyped. Search for a gift by name, or start from one of the lanes.',
      extra: `<form class="search" role="search" action="/search/" method="get"><label class="vh" for="q">Gift name</label>${icon('search')}` +
        '<input id="q" name="q" type="search" minlength="3" maxlength="60" required autocomplete="off" placeholder="Try a mug, a puzzle or a knife"></form>' +
        `${browse}<p class="actions"><a class="btn btn-primary" href="/">Back to the home page${icon('arrow')}</a></p>` }),
  });

  files['assets/site.css'] = css;
  files['assets/site.js'] = siteJs;
  files['assets/ui.js'] = uiJs;
  files['assets/picks.js'] = pickJs;
  files['assets/picks.json'] = picksJson;
  if (santa) files['assets/santa.js'] = santaJs;
  for (const f of fs.readdirSync(FONT_DIR)) if (/\.(woff2|txt)$/.test(f)) files[`fonts/${f}`] = fs.readFileSync(new URL(f, FONT_DIR));
  for (const f of fs.readdirSync(ICON_DIR)) if (/\.(svg|png)$/.test(f)) files[f] = fs.readFileSync(new URL(f, ICON_DIR));
  for (const r of credited) files[ownOf(r).src.slice(1)] = ownOf(r).bytes;
  for (const f of fs.readdirSync(OG_DIR)) if (/\.png$/.test(f)) files[`og/${f}`] = fs.readFileSync(new URL(f, OG_DIR));
  for (const f of fs.readdirSync(PIN_DIR)) if (/^[a-z0-9-]+\.png$|^pins\.json$/.test(f)) files[`pins/${f}`] = fs.readFileSync(new URL(f, PIN_DIR));
  for (const f of fs.readdirSync(STATIC_DIR)) if (/^[0-9a-f]{32}\.txt$/.test(f)) files[f] = fs.readFileSync(new URL(f, STATIC_DIR));
  files['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexed.map((u) => `<url><loc>${esc(u)}</loc></url>`).join('\n')}\n</urlset>\n`;
  files['robots.txt'] = `User-agent: *\nAllow: /\n\nSitemap: ${site.baseUrl}/sitemap.xml\n`;
  files.CNAME = new URL(site.baseUrl).host;
  files['.nojekyll'] = '';
  return files;
}
