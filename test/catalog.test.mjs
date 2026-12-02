// The real catalog: it builds for release, and its dist read back from disk passes the same output audit the
// build runs. The audit is proven here too: each rule gets one planted break in a copy of that dist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build, auditFiles, loadCatalog } from '../build.mjs';
import { glyphFor } from '../src/glyphs.mjs';
import { chipFor } from '../src/render.mjs';
import { ROOT, CONFIG_PATH, tmpDir, walk } from './helpers.mjs';

const CATALOG = path.join(ROOT, 'catalog');
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const dir = tmpDir();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const out = path.join(dir, 'dist');
const res = build({ catalogDir: CATALOG, configPath: CONFIG_PATH, outDir: out, release: true });
const dist = res.errors.length ? {} : Object.fromEntries(walk(out).map((f) => [path.relative(out, f), fs.readFileSync(f, 'utf8')]));
const { rows } = loadCatalog(CATALOG);

test('the real catalog builds for release with no errors or warnings', () => {
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  assert.ok(rows.length >= 100, `${rows.length} rows`);
});

test('the real build, read back from disk, passes the output audit', () => {
  assert.ok(Object.keys(dist).filter((f) => f.endsWith('.html')).length > 50);
  assert.deepEqual(auditFiles(dist, config), []);
});

test('every real page carries the exact footer sentence', () => {
  for (const [f, s] of Object.entries(dist).filter(([f]) => f.endsWith('.html'))) {
    assert.ok(s.match(/<footer\b[\s\S]*?<\/footer>/)?.[0].includes('As an Amazon Associate we earn from qualifying purchases.'), f);
  }
});

test('the audit catches one planted break per rule in the real dist', () => {
  const PAGE = 'gift-exchange/under-25/index.html';
  const tag = config.tags.default;
  const plant = (rel, fn) => {
    const next = fn(dist[rel]);
    assert.notEqual(next, dist[rel], `the break in ${rel} did not land`);
    return auditFiles({ ...dist, [rel]: next }, config);
  };
  const caught = (errors, re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re}, got:\n${errors.join('\n') || '(none)'}`);
  const page = (fn) => plant(PAGE, fn);
  caught(page((s) => s.replace('<p class="blurb">', '<p class="blurb">Now $19. ')), /a card shows "\$" and a digit: \$1/);
  caught(page((s) => s.replace('<p class="blurb">', '<p class="blurb">Only $ 9 today. ')), /a card shows "\$" and a digit/);
  const img = page((s) => s.replace('<p class="blurb">', '<img src="https://m.media-amazon.com/images/I/x.jpg" alt=""><p class="blurb">'));
  caught(img, /names an Amazon image or ad host/);
  caught(img, /has an Amazon <img>/);
  caught(img, /loads https:\/\/m\.media-amazon\.com\/images\/I\/x\.jpg from another host/);
  caught(page((s) => s.replace('<p class="blurb">', '<img src="https://www.amazon.com/x.png" alt=""><p class="blurb">')), /has an Amazon <img>/);
  caught(page((s) => s.replace('Checked ', 'Checked \u2014 ')), /has an em or en dash/);
  caught(page((s) => s.replace('Checked ', 'Checked \u2013 ')), /has an em or en dash/);
  caught(page((s) => s.replace('</h3>', ' \u{1F381}</h3>')), /has an emoji/);
  caught(page((s) => s.replace(`?tag=${tag}"`, '?tag=not-a-configured-tag"')), /outbound link is not amazon\.com\/dp with a configured tag: .*not-a-configured-tag/);
  caught(page((s) => s.replace(/href="https:\/\/www\.amazon\.com\/dp\/[^"]*"/, 'href="https://amzn.to/3abc"')), /outbound link is not amazon\.com\/dp with a configured tag: https:\/\/amzn\.to/);
  caught(page((s) => s.replace(/href="https:\/\/www\.amazon\.com\/dp\/([^?]*)\?/, 'href="https://www.amazon.com/gp/product/$1?')), /outbound link is not amazon\.com\/dp/);
  caught(page((s) => s.replace('</main>', '<a href="https://example.com/">x</a></main>')), /outbound link is not amazon\.com\/dp.*example\.com/);
  caught(page((s) => s.replace(' rel="sponsored nofollow noopener"', ' rel="nofollow"')), /outbound link lacks rel="sponsored nofollow noopener"/);
  caught(page((s) => s.replace(' target="_blank"', '')), /outbound link lacks .*target="_blank"/);
  caught(page((s) => s.replace('</body>', '<script src="https://cdn.example.com/x.js"></script></body>')), /loads https:\/\/cdn\.example\.com\/x\.js from another host/);
  caught(page((s) => s.replace('</head>', '<link rel="stylesheet" href="//fonts.example.com/a.css"></head>')), /loads \/\/fonts\.example\.com\/a\.css from another host/);
  caught(page((s) => s.replace('</body>', '<iframe src="https://ads.example.com/"></iframe></body>')), /loads https:\/\/ads\.example\.com\/ from another host/);
  caught(page((s) => s.replace('</head>', '<style>body{background:url(https://t.example.com/p.gif)}</style></head>')), /loads https:\/\/t\.example\.com\/p\.gif from another host/);
  caught(plant('assets/site.css', (s) => `@import url(https://fonts.googleapis.com/css2?family=X);\n${s}`), /assets\/site\.css: loads https:\/\/fonts\.googleapis\.com/);
  caught(plant('assets/picks.js', (s) => `${s}\nfetch('https://api.example.com/track');`), /assets\/picks\.js: names https:\/\/api\.example\.com\/track/);
  caught(page((s) => s.replace('We earn a commission when you buy through our links.', '')), /has no disclosure strip above the header/);
  caught(page((s) => s.replace(/(<div class="strip">[\s\S]*?<\/div><\/div>)\s*(<header[\s\S]*?<\/header>)/, '$2$1')), /has no disclosure strip above the header/);
  caught(page((s) => s.replace(/(<footer[\s\S]*?)As an Amazon Associate we earn from qualifying purchases\./, '$1We may earn a fee.')), /footer lacks the Amazon Associate sentence/);
  caught(page((s) => s.replaceAll('<li class="card"', '<li class="pick"')), /has Amazon links but no card the audit can read/);
  const json = (fn) => plant('assets/picks.json', (s) => { const d = JSON.parse(s); fn(d); return JSON.stringify(d); });
  caught(json((d) => { d.items[0].d = 'Now $19.'; }), /assets\/picks\.json: card .* shows "\$" and a digit/);
  caught(json((d) => { d.items[0].i = ['$5 gifts']; }), /assets\/picks\.json: card .* shows "\$" and a digit/);
  caught(json((d) => { d.tag = 'not-a-configured-tag'; }), /assets\/picks\.json: tag not-a-configured-tag is not in the config/);
});

test('the audit catches the release verifier\'s thirteen planted breaks', () => {
  const PAGE = 'gift-exchange/under-25/index.html';
  const plant = (rel, fn) => {
    const next = fn(dist[rel]);
    assert.notEqual(next, dist[rel], `the break in ${rel} did not land`);
    return auditFiles({ ...dist, [rel]: next }, config);
  };
  const caught = (errors, re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re}, got:\n${errors.join('\n') || '(none)'}`);
  const page = (fn) => plant(PAGE, fn);
  const buy = /href="https:\/\/www\.amazon\.com\/dp\/[^"]*"/;
  const OUT = /outbound link is not amazon\.com\/dp with a configured tag: https:\/\/amzn\.to\/3abc/;
  caught(page((s) => s.replace(buy, "href='https://amzn.to/3abc'")), OUT);
  caught(page((s) => s.replace(buy, 'href=https://amzn.to/3abc')), OUT);
  caught(page((s) => s.replace(buy, 'HREF="https://amzn.to/3abc"')), OUT);
  caught(page((s) => s.replace('</head>', '<meta http-equiv="refresh" content="0;url=https://amzn.to/3abc"></head>')), /has a meta refresh/);
  caught(page((s) => s.replace('</main>', '<form action="https://collect.example.com/" method="post"><button>Go</button></form></main>')), /loads https:\/\/collect\.example\.com\/ from another host/);
  caught(page((s) => s.replace('<p class="blurb">', '<p class="blurb">Now &#36;5. ')), /a card shows "\$" and a digit: \$5/);
  caught(page((s) => s.replace('<li class="card" data-asin=', '<li data-x="1" class="card" data-asin=').replace('<p class="blurb">', '<p class="blurb">Now $5. ')), /a card shows "\$" and a digit: \$5/);
  const css = (rule) => plant('assets/site.css', (s) => `${s}\n${rule}\n`);
  caught(css('.strip{display:none}'), /CSS \.strip \{ display: none \} could hide the disclosure strip/);
  caught(css('@media (max-width: 40rem) { .strip .wrap { font-size: 0 } }'), /could hide the disclosure strip/);
  caught(css('footer.site p { visibility: hidden }'), /could hide the footer sentence/);
  caught(css('footer.site { position: absolute; left: -9999px }'), /could hide the footer sentence/);
  caught(css('.card h3::after { content: " $9.99" }'), /CSS \.card h3::after adds "\$" and a digit/);
  caught(plant('assets/picks.js', (s) => s.replace("'Checked ' + it.k", () => "'Checked ' + it.k + ' $' + it.b")), /assets\/picks\.js: a script-drawn card shows "\$" and a digit/);
  caught(plant('assets/site.js', (s) => s.replace(`"${config.tags.x}"`, '"xxinvalidtestxx-20"')), /assets\/site\.js: names tag xxinvalidtestxx-20, which is not in the config/);
  caught(plant('assets/picks.js', (s) => s.replace("rel: 'sponsored nofollow noopener', ", '')), /assets\/picks\.js: a script-drawn card's link lacks rel/);
  // And a few neighbors of those breaks.
  caught(page((s) => s.replace('<div class="strip">', '<div class="strip" hidden>')), /the disclosure strip sits in a <div> with hidden/);
  caught(page((s) => s.replace('<footer class="site">', '<footer class="site" style="clip-path: inset(50%)">')), /the footer sentence sits in a <footer> styled clip-path/);
  caught(page((s) => s.replace('</head>', '<style>.strip span{opacity:0}</style></head>')), /<style>: CSS \.strip span \{ opacity: 0 \} could hide the disclosure strip/);
  caught(plant('assets/picks.js', (s) => s.replace("'?tag=' + tag", "'?tag=xxinvalidtestxx-20'")), /links somewhere other than amazon\.com\/dp with a configured tag/);
  caught(plant('assets/picks.js', (s) => s.replace("el('span', { class: 'disc' }, glyph(it.y))", "el('img', { src: '/x.png' })")), /a script-drawn card has a <img>/);
  caught(page((s) => s.replace('</main>', '<script type="application/ld+json">{"url":"https://www.amazon.com/dp/B000000000?tag=xxinvalidtestxx-20"}</script></main>')), /links Amazon with tag xxinvalidtestxx-20/);
});

test('the audit catches the final verifier\'s hiding tricks: @media wrappers, small type, ink on ink, <details>, <noscript>, innerHTML', () => {
  const PAGE = 'gift-exchange/under-25/index.html';
  const plant = (rel, fn) => {
    const next = fn(dist[rel]);
    assert.notEqual(next, dist[rel], `the break in ${rel} did not land`);
    return auditFiles({ ...dist, [rel]: next }, config);
  };
  const caught = (errors, re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re}, got:\n${errors.join('\n') || '(none)'}`);
  const css = (rule) => plant('assets/site.css', (s) => `${s}\n${rule}\n`);
  // @media wrappers that are not print-only.
  caught(css('@media not print{.strip{display:none}}'), /CSS \.strip \{ display: none \} could hide the disclosure strip/);
  caught(css('@media print, (max-width:40rem){footer.site p{display:none}}'), /CSS footer\.site p \{ display: none \} could hide the footer sentence/);
  // Type that shrinks: viewport units, a clamp() floor under 12 px, and the font shorthand with its weight first.
  caught(css('.strip{font-size:1vw}'), /CSS \.strip \{ font-size: 1vw \} could hide the disclosure strip/);
  caught(css('footer.site{font-size:clamp(.25rem,1vw,.8125rem)}'), /CSS footer\.site \{ font-size: clamp\(\.25rem,1vw,\.8125rem\) \} could hide the footer sentence/);
  caught(css('.strip .wrap{font:400 .5rem/1 serif}'), /CSS \.strip \.wrap \{ font: 400 \.5rem\/1 serif \} could hide the disclosure strip/);
  // Text colored like its own background, by the text color, by var(), by the background or by a style attribute.
  caught(css('.strip{color:#15181E}'), /the disclosure strip could be colored like its background: #15181E on var\(--ink\) reads at 1\.00 to 1/);
  caught(css('footer.site p{color:var(--ink)}'), /the footer sentence could be colored like its background: var\(--ink\) on var\(--ink\)/);
  caught(css('.strip{background:#fff}'), /the disclosure strip could be colored like its background: rgba\(255, 255, 255, \.82\) on #fff/);
  caught(plant(PAGE, (s) => s.replace('<footer class="site">', '<footer class="site" style="color:#1a1d24">')), /the footer sentence could be colored like its background: #1a1d24 on var\(--ink\)/);
  // Wrappers that hide: <noscript> around the strip, <details> around the footer sentence.
  caught(plant(PAGE, (s) => s.replace(/<div class="strip">[\s\S]*?<\/div><\/div>/, '<noscript>$&</noscript>')), /the disclosure strip sits in a <noscript>, which can hide it/);
  caught(plant(PAGE, (s) => s.replace(/<p>(As an Amazon Associate[^<]*)<\/p>/, '<details><summary>Notes</summary><p>$1</p></details>')), /the footer sentence sits in a <details>, which can hide it/);
  // innerHTML in the script card builder.
  caught(plant('assets/picks.js', (s) => s.replace("el('h3', {}, it.t)", () => "Object.assign(el('h3', {}), { innerHTML: it.t + ' $' + it.b })")), /assets\/picks\.js: a script-drawn card sets innerHTML/);
});

test('the audit checks every selector that names the strip or the footer, and a see-through background behind them', () => {
  const plant = (rel, fn) => {
    const next = fn(dist[rel]);
    assert.notEqual(next, dist[rel], `the break in ${rel} did not land`);
    return auditFiles({ ...dist, [rel]: next }, config);
  };
  const caught = (errors, re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re}, got:\n${errors.join('\n') || '(none)'}`);
  const css = (rule) => plant('assets/site.css', (s) => `${s}\n${rule}\n`);
  const literal = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The post-launch verifier's eight misses: brackets with spaces, and nested :is(:not(...)) before the subject.
  for (const [sel, what] of [['[ lang ] .strip', 'disclosure strip'], ['html[ lang ] .strip', 'disclosure strip'], ['[lang = "en"] .strip', 'disclosure strip'],
    ['html[lang="en" i] .strip', 'disclosure strip'], [':is(:not(.a), p) .strip', 'disclosure strip'], [':where(:not(#x), em) footer.site p', 'footer sentence'],
    [':is(:not(.a), b) footer.site', 'footer sentence'], ['html:is(:not(.a), b) .strip', 'disclosure strip']]) {
    caught(css(`${sel}{display:none}`), new RegExp(`CSS ${literal(sel)} \\{ display: none \\} could hide the ${what}`));
  }
  // A generic selector with the same brackets and nesting still reaches the strip's <span> through its ancestors.
  caught(css('html[lang="en" i] :is(:not(.a), div) span{display:none}'), /could hide the disclosure strip/);
  // A see-through background shows the cream page under the white text.
  caught(css('.strip{background:transparent}'), /the disclosure strip could be colored like its background: rgba\(255, 255, 255, \.82\) on transparent over var\(--paper\) reads at/);
  caught(css('footer.site{background:none}'), /the footer sentence could be colored like its background: rgba\(255, 255, 255, \.74\) on none over var\(--paper\) reads at/);
  caught(css('.strip{color:inherit}'), /the disclosure strip could be colored like its background: inherit from var\(--ink\) on var\(--ink\)/);
  // Round 3: a quoted "](" or space in an attribute value, and background images, which the audit cannot read.
  caught(css(':not([x="]("]) span{display:none}'), /CSS :not\(\[x="\]\("\]\) span \{ display: none \} could hide the disclosure strip/);
  caught(css('.strip :not([x="]("]){display:none}'), /CSS \.strip :not\(\[x="\]\("\]\) \{ display: none \} could hide the disclosure strip/);
  caught(css(":not([x='] (']) span{display:none}"), /could hide the disclosure strip/);
  // Round 4: an escaped quote inside a quoted value, or an escaped bracket or paren outside one, is not structure.
  for (const rule of ['.strip :not([x="\\"]("]){display:none}', ':not([x="\\"]("]) span{display:none}', '.strip :not([x=\\]\\(]){display:none}',
    ':not([x=\\]\\(]) > .wrap > span{display:none}', ':not([x=\\5d\\28]) span{display:none}']) {
    caught(css(rule), /could hide the disclosure strip/);
  }
  for (const sel of [':not([x="]("]) > .wrap > span', '.strip span:not([d="::](("])', ".strip :not([x='](')])", ":not([x='](')]) span", '.strip :not([x="it\'s]("])']) {
    caught(css(`${sel}{display:none}`), /could hide the disclosure strip/);
  }
  caught(css('.strip{background-image:linear-gradient(#fff,#fff)}'), /the disclosure strip sits on a background image the audit cannot read: background-image: linear-gradient\(#fff,#fff\)/);
  caught(css('.strip .wrap{background:var(--ink) linear-gradient(#fff,#fff)}'), /the disclosure strip sits on a background image the audit cannot read: background: var\(--ink\) linear-gradient/);
  caught(css('footer.site p{background-image:url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E")}'), /the footer sentence sits on a background image the audit cannot read: background-image: url\(/);
  // A generic rule whose ancestors are not the strip's stays out, as the real .answers span rule does.
  const quiet = css('.answers span{display:none}');
  assert.ok(!quiet.some((e) => /answers/.test(e)), quiet.join('\n'));
  // Round 5: namespace prefixes and spaces inside a bracket.
  for (const sel of ['[*|lang="en" i] span', '[*|lang = en] span', '[|lang="en" i] span', 'html[*|lang="en" s] .wrap > span',
    '[*|lang^="e" i] span', '[*|lang="EN" i] .wrap span']) {
    caught(css(`${sel}{display:none}`), /could hide the disclosure strip/);
  }
  caught(css('[*|lang="en" i] p{display:none}'), /could hide the footer sentence/);
  caught(css('[*|lang = en] p{display:none}'), /could hide the footer sentence/);
  // Round 6: a "{" inside a quoted or escaped selector value, and a statement at-rule before the rule.
  for (const rule of [':not([x="{"]) span{display:none}', ':not([x=\\{]) span{display:none}', '.strip:not([x="{"]){display:none}',
    '@x; .strip{display:none}', '@import url(x.css); .strip{display:none}', '@charset "utf-8"; .strip{display:none}',
    '@media screen{@x; .strip{display:none}}', '@x "a;b"; .strip{display:none}']) {
    caught(css(rule), /could hide the disclosure strip/);
  }
  // Round 7: a string that a newline ends, and a quote inside an unquoted url().
  for (const rule of ['@x "a\n;.a{}\n.strip{display:none}', '.a "x\n{}\n.strip{display:none}', ".a[x='b\n]{}\n.strip{display:none}",
    "@import url(x'y); .strip{display:none}", '@x "a\n;.strip{display:none}']) {
    caught(css(rule), /could hide the disclosure strip/);
  }
  for (const head of ['@charset "utf-8;\n', '@import "reset.css;\n']) {
    caught(plant('assets/site.css', (s) => `${head}${s}\n.strip{display:none}\n`), /could hide the disclosure strip/);
  }
  caught(css('.strip .wrap{background-image:url()}'), /the disclosure strip sits on a background image/);
  caught(css('footer.site{background:url() #15181E}'), /the footer sentence sits on a background image/);
  for (const rule of ['.strip a{background-image:linear-gradient(#fff,#fff)}', '.card{background-image:linear-gradient(#fff,#fff)}', '.strip{background-image:none}']) {
    const calm = css(rule);
    assert.ok(!calm.some((e) => e.includes(rule.slice(0, rule.indexOf('{')).trim()) || /background image/.test(e)), calm.join('\n'));
  }
});

test('the about page\'s line on who each pick suits holds for every real card', () => {
  // A toy shows its ages; every other card names a person, a group (family) or a household (a new home). A new kind
  // of recipient fails here, so the about line gets reread.
  assert.ok(rows.every((r) => (r.lane === 'toys') === Array.isArray(r.ages)));
  assert.deepEqual([...new Set(rows.filter((r) => !r.ages).map(chipFor))].sort(),
    ['For a baker', 'For a coffee lover', 'For a coworker', 'For a friend', 'For a home cook', 'For a new home', 'For anyone', 'For family']);
  assert.match(dist['about/index.html'], /the ages for a toy, and for the rest a person, a group or a household, such as a coworker, family or a new home\./);
});

test('card glyphs match their products', () => {
  const glyph = (lane, asin) => {
    const r = rows.find((x) => x.lane === lane && x.asin === asin);
    assert.ok(r, `${lane} ${asin} is not in the catalog`);
    return glyphFor(r.interests, r.lane, r.title);
  };
  const expected = {
    'gift-exchange': {
      B000VJRP0S: 'drink', B0047BIWSK: 'drink', B0CTKW6P3Z: 'drink', // tea, coffee press, mug warmer
      B00006JSUA: 'cook', B07MXH97LR: 'cook', B00UXI3PLU: 'cook', B07F2NNF64: 'cook', // skillet, both chocolates, hot sauce
      B00CD0KZ78: 'plant', B0DJ19VGDD: 'plant', // mushroom grow kit, LEGO Botanicals orchid
      B0913NCP54: 'game', B09HN594TL: 'music', B01MTB55WH: 'music', B07WNRN9WQ: 'read', // puzzle, earbuds, speaker, reading light
    },
    toys: { B001Q3KU9Q: 'build', B00000IZKX: 'gift', B08V8G1FW3: 'tech', B0G53L3GF1: 'music', B0948B4DB4: 'sport' },
    kitchen: {
      1476753830: 'read', '0393081087': 'read', 1984826964: 'read', B00006JSUA: 'cook', B00GY0REZO: 'drink', // cookbooks, skillet, mug
      B0000CDVD2: 'whisk', B003922L12: 'whisk', B00151WA06: 'knife', B07PZF3QS3: 'knife', B01LZUAFSL: 'knife', // scoop, mixer, zester, shears, chopper
      B07XXSYLL8: 'flame', B07B5BHKDZ: 'flame', B0036OQWTU: 'jar', B01DZQT9CU: 'jar', // thermometer, chimney starter, lazy Susan, sandwich bag
    },
  };
  for (const [lane, want] of Object.entries(expected)) {
    for (const [asin, name] of Object.entries(want)) assert.equal(glyph(lane, asin), name, `${lane} ${asin}`);
  }
  // No kitchen glyph covers more than a third of the lane.
  const kitchen = rows.filter((r) => r.lane === 'kitchen');
  const counts = {};
  for (const r of kitchen) { const g = glyphFor(r.interests, r.lane, r.title); counts[g] = (counts[g] || 0) + 1; }
  for (const [g, n] of Object.entries(counts)) assert.ok(n <= kitchen.length / 3, `${g} draws ${n} of ${kitchen.length} kitchen cards`);
  // Without a title (the two-argument call), a pick draws what it drew before the title rules.
  assert.equal(glyphFor(['food-and-drink'], 'gift-exchange'), 'drink');
  assert.equal(glyphFor(['desk-and-office', 'cozy'], 'gift-exchange'), 'tech');
});
