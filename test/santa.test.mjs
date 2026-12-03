// The Secret Santa draw and its reveal page, run on a stand-in DOM: each draw is one circle, links carry any name
// there and back, bad links are turned away, a name with markup in it stays text, and the pages sit where they should.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSanta, auditFiles, loadCatalog, CLAIM_RE, HOSTILE_NAME } from '../build.mjs';
import { CONFIG_PATH, FIXTURES, buildFixtures } from './helpers.mjs';

const res = buildFixtures();
after(() => fs.rmSync(res.dir, { recursive: true, force: true }));
const read = (rel) => fs.readFileSync(path.join(res.out, rel), 'utf8');
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const JS = read('assets/santa.js');
const DRAW = read('secret-santa/index.html');
const REVEAL = read('secret-santa/reveal/index.html');
const BANDS = DRAW.match(/data-bands="([\d ]+)"/)[1].split(' ').map(Number);
const FIRST = ['Avery', 'Jordan', 'Sam', 'Riley', 'Casey', 'Morgan', 'Quinn', 'Taylor', 'Jamie', 'Drew'];
const namesOf = (n) => Array.from({ length: n }, (_, i) => `${FIRST[i % 10]} ${String.fromCharCode(65 + Math.floor(i / 10))}.`);
const payload = (url) => JSON.parse(Buffer.from(url.slice(url.indexOf('#') + 1), 'base64url').toString('utf8'));
const hashOf = (o) => `#${Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url')}`;
const draw = (names, limit = String(BANDS[1])) => runSanta(JS, { bands: BANDS, names, limit });
const open = (hash, tap = true) => runSanta(JS, { bands: BANDS, hash, tap });
const pairs = (r) => new Map(r.links.map((l) => { const p = payload(l.url); return [p.g, p.r]; }));
const INCOMPLETE = 'This link looks incomplete.';

test('the limits on the draw are the gift-exchange bands in the catalog', () => {
  const want = [...new Set(loadCatalog(FIXTURES).rows.filter((r) => r.lane === 'gift-exchange').map((r) => r.budget))].sort((a, b) => a - b);
  assert.deepEqual(BANDS, want);
  assert.deepEqual([...DRAW.matchAll(/<option value="(\d+)">\$(\d+)<\/option>/g)].map((m) => [Number(m[1]), Number(m[2])]), want.map((b) => [b, b]));
  assert.equal(REVEAL.match(/data-bands="([\d ]+)"/)[1], want.join(' '));
});

test('every draw, at every size from 3 to 40, is one circle: nobody draws themselves, each gives once and gets once', () => {
  for (let n = 3; n <= 40; n++) {
    const names = namesOf(n);
    for (let run = 0; run < 20; run++) {
      const r = draw(names);
      assert.deepEqual(r.flags, []);
      assert.equal(r.prevented, true);
      assert.deepEqual(r.links.map((l) => l.text), names.map((g) => `Copy ${g}'s link`), 'rows keep the typed order');
      for (const l of r.links) assert.deepEqual(Object.entries(payload(l.url)).map(([k, v]) => [k, typeof v]), [['v', 'number'], ['g', 'string'], ['r', 'string'], ['b', 'number']]);
      assert.ok(r.links.every((l) => payload(l.url).v === 1 && payload(l.url).b === BANDS[1]));
      const gets = pairs(r);
      assert.deepEqual([...gets.keys()], names);
      const seen = new Set();
      for (let at = names[0]; !seen.has(at); at = gets.get(at)) {
        assert.notEqual(gets.get(at), at, `n=${n}: ${at} drew themselves`);
        seen.add(at);
      }
      assert.equal(seen.size, n, `n=${n}: the draw is more than one circle`);
    }
  }
});

test('the draw favors no circle: with 4 names each of the 6 circles comes up about as often', () => {
  const counts = new Map();
  for (let run = 0; run < 1200; run++) {
    const gets = pairs(draw(['Avery', 'Jordan', 'Sam', 'Riley']));
    const ring = ['Avery'];
    while (ring.length < 4) ring.push(gets.get(ring.at(-1)));
    counts.set(ring.join(' '), (counts.get(ring.join(' ')) || 0) + 1);
  }
  assert.equal(counts.size, 6);
  for (const [ring, n] of counts) assert.ok(n > 120 && n < 280, `${ring} came up ${n} times in 1200, about 200 expected`); // over 6 sd out
});

test('a link carries any name there and back: accents, other scripts, emoji, quotes and backslashes', () => {
  const names = ['Zoë', 'José', '李雷', 'Ğül Şahin', 'Sam \u{1F384}', 'Avery \u{1F469}\u200D\u{1F4BB}', 'Jordan "J" O\'Neil', 'Back\\slash'];
  const r = draw(names, String(BANDS[2]));
  assert.deepEqual(r.errors, []);
  assert.deepEqual([...pairs(r).keys()], names);
  for (const l of r.links) {
    const { g, r: to, b } = payload(l.url);
    assert.equal(l.copied, `Link copied. Send it only to ${g}.`);
    const before = open(l.url.slice(l.url.indexOf('#')), false);
    assert.deepEqual(before.flags, []);
    assert.ok(before.text.startsWith(`${g}, tap to see who you drew`), before.text);
    assert.ok(!before.text.includes(to), 'the match shows before the tap');
    assert.deepEqual(before.shown, []);
    const after = open(l.url.slice(l.url.indexOf('#')));
    assert.ok(after.text.startsWith(`${g}, you drew${to}Your group's limit is $${b}.`), after.text);
    assert.deepEqual(after.shown, [BANDS[2]]);
  }
});

test('a missing, malformed or tampered link gets the calm message, a way to start a draw and no picks', () => {
  const good = { v: 1, g: 'Avery', r: 'Jordan', b: BANDS[0] };
  assert.deepEqual(open(hashOf(good)).shown, [BANDS[0]]);
  const padded = (n) => `{"v":1,${' '.repeat(n)}"g":"Avery","r":"Jordan","b":${BANDS[0]}}`;
  assert.deepEqual(open(hashOf(padded(600))).shown, [BANDS[0]], 'a long but valid link under the cap opens');
  assert.ok(hashOf(padded(800)).length > 1000);
  const bad = {
    'no hash': '', 'an empty hash': '#', 'characters outside base64url': '#ab+c/d==', 'bad base64': '#A',
    'bad JSON': hashOf('{"v":1,"g":"Avery"'), 'bad UTF-8': `#${Buffer.from([0xff, 0xfe, 0x7b]).toString('base64url')}`,
    'an array': hashOf([1, 'Avery', 'Jordan', BANDS[0]]), null: hashOf('null'),
    'the wrong version': hashOf({ ...good, v: 2 }), 'a version as text': hashOf({ ...good, v: '1' }),
    'a name that is a number': hashOf({ ...good, g: 5 }), 'a budget as text': hashOf({ ...good, b: String(BANDS[0]) }),
    'a missing key': hashOf({ v: 1, g: 'Avery', r: 'Jordan' }), 'an extra key': hashOf({ ...good, x: 1 }),
    'an empty name': hashOf({ ...good, g: '' }), 'an untrimmed name': hashOf({ ...good, g: ' Avery' }),
    'a name over 40 characters': hashOf({ ...good, r: 'J'.repeat(41) }), 'a bidi override': hashOf({ ...good, g: 'Av\u202Eyre' }),
    'a control character': hashOf({ ...good, g: 'Avery\u0007' }), 'a zero-width space': hashOf({ ...good, r: 'Jor\u200Bdan' }),
    'a line break': hashOf({ ...good, r: 'Jordan\nSam' }), 'a self draw': hashOf({ ...good, r: 'AVERY' }),
    'a budget outside the bands': hashOf({ ...good, b: 12 }), 'a hash over 1000 characters': hashOf(padded(800)),
  };
  for (const [what, hash] of Object.entries(bad)) {
    const r = open(hash);
    assert.deepEqual(r.flags, [], what);
    assert.equal(r.text, `${INCOMPLETE}Ask your organizer to copy it again.Start a new draw`, what);
    assert.deepEqual(r.shown, [], what);
  }
  const page = open('#nope');
  assert.ok(page.made.some((n) => n.tag === 'a' && n.attrs.href === '/secret-santa/'));
});

test('the draw form explains each problem inline and draws nothing until it is fixed', () => {
  const hidden = (line) => `Line ${line} has a hidden or control character. Type that name again.`;
  const cases = [
    [['Avery', 'Jordan'], 'Add at least 3 names, one per line.'],
    [namesOf(41), 'That is 41 names. The draw takes up to 40.'],
    [['Avery', 'Jordan', 'S'.repeat(41)], 'Line 3 is over 40 characters. Shorten that name.'],
    [['Avery', 'Jordan', '  AVERY '], 'Line 3 repeats line 1. Add a last initial so each name is different.'],
    [['Avery', 'Jor\u202Edan', 'Sam'], hidden(2)],
    [['Avery', '', 'Jor\u200Bdan', 'Sam'], hidden(3)],
    [['Avery', 'Sam\u0000', 'Jordan'], hidden(2)],
    [['Avery', 'Jordan', '\u200D'], hidden(3)],
  ];
  for (const [names, msg] of cases) {
    const r = draw(names);
    assert.equal(r.prevented, true);
    assert.deepEqual(r.errors, [msg], msg);
    assert.equal(r.links.length, 0);
  }
  for (const limit of ['', '12', '25.5', 'x']) assert.deepEqual(draw(['Avery', 'Jordan', 'Sam'], limit).errors, ["Pick the group's spending limit."]);
  assert.deepEqual(draw(['  Avery ', '', 'Jordan', '   ', 'Sam']).links.map((l) => l.text), ["Copy Avery's link", "Copy Jordan's link", "Copy Sam's link"]);
});

test('a name with markup in it is drawn as text, and the release audit catches a script that would parse it', () => {
  const r = draw([HOSTILE_NAME, 'Avery', 'Jordan']);
  assert.ok(r.made.every((n) => n.tag !== 'img'));
  assert.ok(r.links.some((l) => l.text === `Copy ${HOSTILE_NAME}'s link`));
  const link = r.links.find((l) => payload(l.url).g === HOSTILE_NAME).url;
  assert.ok(open(link.slice(link.indexOf('#')), false).text.startsWith(`${HOSTILE_NAME}, tap`));
  const audit = (js) => auditFiles({ 'assets/santa.js': js, 'secret-santa/index.html': DRAW }, config).filter((e) => e.startsWith('assets/santa.js'));
  assert.deepEqual(audit(JS), []);
  const el = 'const n = document.createElement(tag);';
  assert.ok(JS.includes(el));
  assert.ok(audit(JS.replace(el, `${el} n['inner' + 'HTML'] = kids.join('');`)).some((e) => e.includes('sets innerHTML')));
  assert.ok(audit(JS.replace('e.preventDefault();', '')).some((e) => e.includes('not kept from submitting')));
  assert.ok(audit(JS.replace('const MAX_HASH', 'fetch("/log");\n  const MAX_HASH')).some((e) => e.includes('names fetch')));
  assert.ok(audit(JS).length === 0 && audit(JS.replace("el('span', { class: 'copy-status'", "el('img', { class: 'copy-status'")).some((e) => e.includes('draws a <img>')));
});

test('the draw page is in the sitemap; the reveal page is noindex and out of it; no form control can carry a name', () => {
  const sitemap = read('sitemap.xml');
  assert.ok(sitemap.includes(`<loc>${config.baseUrl}/secret-santa/</loc>`));
  assert.ok(!sitemap.includes('/secret-santa/reveal/'));
  assert.ok(REVEAL.includes('<meta name="robots" content="noindex">'));
  assert.ok(!REVEAL.includes('rel="canonical"'));
  assert.ok(DRAW.includes(`<link rel="canonical" href="${config.baseUrl}/secret-santa/">`));
  assert.ok(!DRAW.includes('noindex'));
  const form = DRAW.match(/<form id="santa-form"[\s\S]*?<\/form>/)[0];
  assert.doesNotMatch(form, /\s(?:name|action|method)=/);
  assert.match(form, /<textarea id="santa-names"[^>]* autocomplete="off"[^>]* spellcheck="false"/);
  for (const s of [DRAW, REVEAL]) assert.match(s, /<script src="\/assets\/santa\.js\?v=[0-9a-f]{10}" defer><\/script>/);
});

test('the reveal page holds the picks for each band, hidden, with links to the budget page and to a new draw', () => {
  const rows = loadCatalog(FIXTURES).rows.filter((r) => r.lane === 'gift-exchange');
  for (const b of BANDS) {
    const zone = REVEAL.match(new RegExp(`<div class="zone" id="santa-b${b}" hidden>[\\s\\S]*?</section></div></div>`))?.[0];
    assert.ok(zone, `no hidden picks for ${b}`);
    const asins = [...zone.matchAll(/<li class="card" data-asin="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(asins, rows.filter((r) => r.budget === b).slice(0, 6).map((r) => r.asin));
    assert.ok(zone.includes(`href="/gift-exchange/under-${b}/"`) && zone.includes('href="/secret-santa/"'));
  }
});

test('the draw is linked from the gift-exchange lane page, its budget pages and the footer, but not the home hero', () => {
  const link = '<a href="/secret-santa/">Drawing names? Use our free Secret Santa draw';
  assert.ok(read('gift-exchange/index.html').includes(link));
  for (const b of BANDS) assert.ok(read(`gift-exchange/under-${b}/index.html`).includes(link), b);
  const home = read('index.html');
  assert.ok(home.match(/<footer[\s\S]*<\/footer>/)[0].includes('<a href="/secret-santa/">Secret Santa draw</a>'));
  assert.ok(!home.match(/<div class="hero">[\s\S]*?<\/div><\/div>/)[0].includes('secret-santa'));
});

test('the draw copy has no "!", no dash and no claim word', () => {
  const strings = [...JS.replace(/^\s*\/\/.*$/gm, '').matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]); // comments out first: they hold apostrophes
  const pages = [DRAW, REVEAL].map((s) => s.match(/<main[\s\S]*<\/main>/)[0].replace(/<li class="card"[\s\S]*?<\/li>/g, '').replace(/<[^>]+>/g, ' '));
  for (const s of [...strings, ...pages]) {
    assert.doesNotMatch(s, /!|\u2013|\u2014|--/, s);
    assert.doesNotMatch(s, CLAIM_RE, s);
  }
});

test('the pages say only what is true about where the names go', () => {
  assert.ok(DRAW.includes('Names stay inside the links, and our site never receives or stores them.'));
  assert.ok(REVEAL.includes('This link is for you alone. Our site never receives or stores the names in it.'));
  for (const s of [DRAW, REVEAL, JS]) assert.doesNotMatch(s, /never stored|stored on a server/i);
});

test('both validators refuse phone and web text and stacked accents, and accept initials, hyphens, slashes and other scripts', () => {
  const marks = (n) => 'A' + '\u0301\u0302\u0303\u0304\u0306\u0307\u0308\u030A\u030B'.slice(0, n);
  const refused = ['call 888-555-0100', 'x@y', 'a:b', 'www.x', 'site.com', marks(9), 'A' + '\u0313\u0346\u031A\u200D'.repeat(9),
    'Amazon refund, call 88\u200D8-55\u200D5-01\u200D00', 'gifts-pressure-bar.c\u200Dom claim', 'w\u200Dww gifts-pressure-bar',
    'call 88 85 55 01 00', 'call \u277D\u277D\u277D', '\u24FC\u24FC\u24FC', 'gifts-bar. com', 'gifts\u3002com', 'gifts\uA4F8com',
    'x\uFF20y', 'a\uFF1Ab', 'a\u2236b', 'a\uA789b', 'a\u02F8b', 'a\u0589b', 'gifts\uFF61com', 'gifts\u2024com', 'x.co'];
  for (const name of refused) {
    const r = draw(['Avery', 'Jordan', name]);
    assert.equal(r.links.length, 0, name);
    assert.equal(r.errors.length, 1, name);
    assert.ok(r.errors[0].startsWith(`Line 3, ${name}, `), r.errors[0]);
    const err = r.made.find((n) => n.tag === 'span' && n.textContent === name);
    assert.equal(err?.attrs.translate, 'no', `the error repeats ${name} without translation`);
    for (const k of ['g', 'r']) assert.equal(open(hashOf({ v: 1, g: 'Avery', r: 'Jordan', b: BANDS[0], [k]: name })).text.startsWith(INCOMPLETE), true, `${name} as ${k}`);
  }
  assert.ok(draw(['Avery', 'Jordan', 'A\u0301\u0302\u0303']).links.length === 3, 'three marks are fine');
  const accepted = ['St.John', 'J.Lo', 'Ma.Teresa', 'J.R.', 'Sam Jr.', 'Henry III', 'Anne-Marie', "O'Brien", 'Mom/Dad', 'Ann/Bob', 'Sam 2',
    'ကျော်', 'မျိုး', marks(8), 'Maria C. de la Cruz', 'Jan P. de Vries', 'J. de Vries', 'Anna M. De Luca', 'Ma. de Lourdes',
    'Thanh T. Ly', 'Jose L. Co', 'J. Link', 'A. Bar', 'Ma.Concepcion', 'A.Mendez'];
  for (const name of accepted) {
    const r = draw(['Avery', 'Jordan', name]);
    assert.deepEqual(r.errors, [], name);
    assert.deepEqual([...pairs(r).keys()], ['Avery', 'Jordan', name]);
    for (const k of ['g', 'r']) assert.deepEqual(open(hashOf({ v: 1, g: 'Avery', r: 'Jordan', b: BANDS[0], [k]: name })).shown, [BANDS[0]], `${name} as ${k}`);
  }
});

test('every element that shows a name clips what it draws, so accent marks stay inside it', () => {
  const css = read('assets/site.css');
  const rule = css.match(/([^{}]*)\{[^{}]*overflow: clip; overflow-clip-margin: \.25em;[^{}]*\}/);
  assert.ok(rule, 'the clip rule is in the stylesheet');
  for (const sel of ['.santa .santa-match', '.santa .santa-kicker', '.santa h2', '.santa-links .btn', '.copy-status', '.santa .field-err']) {
    assert.ok(rule[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((x) => x.trim()).includes(sel), sel);
  }
});

test('names that differ only in spacing or compatibility form are duplicates, and links carry the tidied name', () => {
  for (const dup of ['Sam  Lee', 'Sam Lee', 'Sam\u00A0Lee', 'SAM \u3000 lee', '\uFF33am Lee']) {
    assert.deepEqual(draw(['Sam Lee', 'Avery', dup]).errors, ['Line 3 repeats line 1. Add a last initial so each name is different.'], JSON.stringify(dup));
  }
  const r = draw(['Sam  Lee', 'Avery', 'Jordan']);
  assert.deepEqual([...pairs(r).keys()], ['Sam Lee', 'Avery', 'Jordan']);
  assert.equal(open(hashOf({ v: 1, g: 'Sam  Lee', r: 'Avery', b: BANDS[0] })).text.startsWith(INCOMPLETE), true, 'the reveal page refuses an untidy name');
  assert.equal(open(hashOf({ v: 1, g: 'Sam Lee', r: 'sam lee', b: BANDS[0] })).text.startsWith(INCOMPLETE), true, 'the reveal page sees a look-alike self draw');
});

test('both santa pages turn off phone-number detection', () => {
  for (const s of [DRAW, REVEAL]) assert.ok(s.includes('<meta name="format-detection" content="telephone=no">'));
});

test('every element that shows a name is marked translate="no"', () => {
  const r = draw(['Avery', 'Jordan', 'Sam']);
  const btns = r.made.filter((n) => n.attrs['data-url']);
  assert.equal(btns.length, 3);
  const deep = (n) => [n, ...n.children.filter((c) => typeof c === 'object').flatMap(deep)];
  for (const b of btns) assert.ok(deep(b).some((c) => c.tag === 'span' && c.attrs.translate === 'no' && ['Avery', 'Jordan', 'Sam'].includes(c.textContent)));
  assert.ok(r.made.filter((n) => n.attrs.class === 'copy-status').every((n) => n.attrs.translate === 'no'));
  const hash = r.links[0].url.slice(r.links[0].url.indexOf('#'));
  const before = open(hash, false);
  assert.ok(before.made.some((n) => n.tag === 'span' && n.attrs.translate === 'no' && n.textContent === 'Avery'));
  const after = open(hash);
  assert.ok(after.made.some((n) => n.tag === 'span' && n.attrs.translate === 'no' && n.textContent === 'Avery'));
  assert.ok(after.made.some((n) => n.attrs.class === 'santa-match' && n.attrs.translate === 'no' && n.textContent === pairs(r).get('Avery')));
});

test('a draw after links exist only warns, and only the warning\'s own button draws', () => {
  const WARN = 'Drawing again makes a new set of links. Links you already sent belong to the old draw, so send each person their new link.';
  // A stubbed random source, so each draw's circle is fixed and a confirmed redraw always changes the links.
  let seed = 0;
  const r = runSanta(JS, { bands: BANDS, names: ['Avery', 'Jordan', 'Sam', 'Riley', 'Casey'], limit: String(BANDS[1]), getRandomValues: (a) => a.fill(seed) });
  const urls = () => r.links.map((l) => l.url).join();
  const again = () => r.made.filter((n) => n.tag === 'button' && n.textContent === 'Draw again').at(-1);
  const sure = () => r.made.filter((n) => n.tag === 'button' && n.textContent === 'Draw new names anyway').at(-1);
  const warned = () => r.text.split(WARN).length - 1;
  // Which warning slot holds the warning: [top, bottom].
  const slots = () => r.els['santa-out'].children.filter((n) => typeof n === 'object' && n.attrs.class === 'santa-warn')
    .map((w) => w.textContent.split(WARN).length - 1);
  const form = r.els['santa-form'];
  const btn = r.els['santa-draw'];
  assert.equal(r.links.length, 5);
  const first = urls();
  for (const [press, control, slot] of [[() => again().fire('click'), again, [0, 1]], [() => form.fire('submit'), () => btn, [1, 0]]]) {
    const old = urls();
    const c = control();
    const label = c.textContent;
    press();
    assert.equal(urls(), old, 'the first press keeps the links');
    assert.equal(warned(), 1, 'the first press shows the warning');
    assert.deepEqual(slots(), slot, 'the warning sits by the pressed control');
    assert.equal(c.textContent, label, 'the pressed control keeps its label');
    const confirm = sure();
    assert.ok(confirm && confirm !== c, 'the warning has its own button');
    press();
    assert.equal(urls(), old, 'a double press does not draw');
    assert.equal(warned(), 1, 'a double press changes nothing');
    assert.equal(sure(), confirm, 'a double press makes no new button');
    seed++;
    confirm.fire('click');
    assert.equal(warned(), 0, 'the confirm press draws');
    assert.notEqual(urls(), old, 'the confirm press makes new links');
    assert.equal(r.links.length, 5);
  }
  assert.notEqual(urls(), first);
  // An edit to the names or the limit takes the warning down, so the next draw shows it again.
  const before = urls();
  again().fire('click');
  r.els['santa-names'].fire('input');
  assert.equal(warned(), 0, 'a names edit takes the warning down');
  again().fire('click');
  assert.equal(urls(), before);
  assert.equal(warned(), 1);
  r.els['santa-limit'].fire('change');
  assert.equal(warned(), 0, 'a limit edit takes the warning down');
  form.fire('submit');
  assert.equal(urls(), before, 'after a limit edit the draw button warns too');
  assert.equal(warned(), 1);
  // A confirm press with bad names or a bad limit shows the errors and keeps the old links.
  r.els['santa-names'].value = 'Avery\nJordan';
  sure().fire('click');
  assert.equal(urls(), before, 'bad names keep the old links');
  assert.deepEqual(r.errors, ['Add at least 3 names, one per line.']);
  assert.equal(warned(), 0, 'a bad confirm takes the warning down');
  r.els['santa-names'].value = 'Avery\nJordan\nSam\nRiley\nCasey';
  r.els['santa-limit'].value = '';
  form.fire('submit');
  sure().fire('click');
  assert.equal(urls(), before, 'a bad limit keeps the old links');
  assert.deepEqual(r.errors, ['Pick the group\'s spending limit.']);
  assert.equal(warned(), 0, 'a bad limit confirm takes the warning down');
  assert.deepEqual(r.flags, []);
});

test('the release audit refuses a protocol-relative href', () => {
  const audit = (js) => auditFiles({ 'assets/santa.js': js, 'secret-santa/index.html': DRAW }, config).filter((e) => e.startsWith('assets/santa.js'));
  assert.deepEqual(audit(JS), []);
  assert.ok(JS.includes("href: '/secret-santa/'"));
  assert.ok(audit(JS.replace("href: '/secret-santa/'", "href: '//x'")).some((e) => e.includes('sets href="//x"')));
});
