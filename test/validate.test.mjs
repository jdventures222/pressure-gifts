// The catalog and config validators: each rule gets a planted bad row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRows, validateConfig, loadCatalog } from '../build.mjs';
import { FIXTURES, CONFIG_PATH } from './helpers.mjs';
import fs from 'node:fs';

// Our own three tags; tests never spell out a tag that could be someone else's Associates ID.
const REAL = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).tags;

const good = (over = {}) => ({
  asin: 'B0TEST0099', title: 'A sturdy mug', blurb: 'Holds a lot of coffee.', lane: 'gift-exchange', budget: 25,
  ages: null, interests: ['coffee'], recipients: ['coworker'], checked_at: '2026-12-01', ...over,
});
const rejects = (rows, pattern) => {
  const errors = validateRows(rows);
  assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern}, got:\n${errors.join('\n') || '(no errors)'}`);
};

test('the fixture catalog and a good row pass', () => {
  const { rows, labels, errors } = loadCatalog(FIXTURES);
  assert.deepEqual(errors, []);
  assert.ok(labels.every((l) => !l.includes('evidence')), 'kitchen.evidence.json must be skipped');
  assert.deepEqual(validateRows(rows, labels), []);
  assert.deepEqual(validateRows([good()]), []);
  assert.deepEqual(validateRows([good({ asin: '000000001X' }), good({ top: true, asin: 'B0TEST0098' })]), []);
  assert.deepEqual(validateRows([good({ lane: 'toys', budget: 10, ages: [0, 2] })]), []);
});

test('rejects a bad ASIN', () => {
  for (const asin of ['B1TEST0001', 'B0test0001', 'B0TEST001', 'B0TEST00001', '12345678Y9', '', 42]) {
    rejects([good({ asin })], /is not an ASIN/);
  }
});

test('rejects a budget that is not a band of its lane', () => {
  rejects([good({ lane: 'kitchen', budget: 10 })], /budget 10 is not a kitchen band/);
  rejects([good({ lane: 'toys', budget: 15, ages: [3, 5] })], /budget 15 is not a toys band/);
  rejects([good({ budget: 100 })], /budget 100 is not a gift-exchange band/);
  rejects([good({ budget: '25' })], /is not a gift-exchange band/);
});

test('rejects a duplicate ASIN within a lane, and allows it across lanes', () => {
  rejects([good(), good()], /duplicate asin in gift-exchange/);
  assert.deepEqual(validateRows([good(), good({ lane: 'kitchen' })]), []);
});

test('rejects a price key', () => {
  for (const key of ['price', 'list_price', 'priceUsd']) rejects([good({ [key]: 19 })], new RegExp(`key "${key}" is not allowed`));
});

test('rejects an image, photo or rating key', () => {
  for (const key of ['image', 'imageUrl', 'img', 'photo', 'rating']) rejects([good({ [key]: 'x' })], new RegExp(`key "${key}" is not allowed`));
});

test('rejects an over-long title', () => {
  assert.deepEqual(validateRows([good({ title: 'x'.repeat(70) })]), []);
  rejects([good({ title: 'x'.repeat(71) })], /title is 71 chars, the limit is 70/);
});

test('rejects an over-long blurb', () => {
  assert.deepEqual(validateRows([good({ blurb: 'x'.repeat(110) })]), []);
  rejects([good({ blurb: 'x'.repeat(111) })], /blurb is 111 chars, the limit is 110/);
});

test('rejects the other schema breaks', () => {
  rejects([good({ title: 'Great mug for $5 off' })], /title must not show a price/);
  rejects([good({ blurb: 'Warm \u2014 and big' })], /blurb must not contain an em or en dash/);
  rejects([good({ lane: 'pets' })], /lane "pets" must be one of/);
  rejects([good({ lane: 'toys', budget: 10, ages: null })], /ages must be \[min, max\]/);
  rejects([good({ lane: 'toys', budget: 10, ages: [5, 3] })], /ages must be \[min, max\]/);
  rejects([good({ ages: [3, 5] })], /ages must be null outside the toys lane/);
  rejects([good({ checked_at: '2026-02-30' })], /checked_at must be a real date/);
  rejects([good({ interests: 'coffee' })], /interests must be an array/);
  rejects([good({ top: 'yes' })], /top must be true or false/);
  rejects([good({ source: 'x' })], /unknown key "source"/);
  const { recipients, ...missing } = good();
  rejects([missing], /missing key "recipients"/);
});

test('every text field rejects "$" and a digit, an em or en dash, and an emoji', () => {
  const PRICE = 'must not show a price', DASH = 'must not contain an em or en dash', EMOJI = 'must not contain an emoji';
  const breaks = [['$5', PRICE], ['$ 12', PRICE], ['\uFF049', PRICE], ['\uFE69 9', PRICE], ['9.99 USD', PRICE], ['10 dollars', PRICE],
    ['a \u2014 b', DASH], ['a \u2013 b', DASH], ['a \u2012 b', DASH], ['a \u2015 b', DASH], ['gift \u{1F381}', EMOJI], ['\u2764\uFE0F', EMOJI], ['\u{1F1FA}\u{1F1F8}', EMOJI]];
  for (const [text, why] of breaks) {
    rejects([good({ title: `Mug ${text}` })], new RegExp(`title ${why}`));
    rejects([good({ blurb: `Mug ${text}` })], new RegExp(`blurb ${why}`));
    rejects([good({ interests: ['coffee', text] })], new RegExp(`interests\\[1\\] ${why}`));
    rejects([good({ recipients: [text] })], new RegExp(`recipients\\[0\\] ${why}`));
  }
  assert.deepEqual(validateRows([good({ blurb: 'Fits a 12-cup pot, 2 to 4 players, and US$-free text.' })]), []);
});

test('rejects a title or blurb that makes a popularity, quality or price claim', () => {
  for (const phrase of ['A real deal', 'Deals on mugs', 'a steal', 'a bargain', 'a top seller', 'Top-Selling', 'quietly loved', 'loved by every age', 'easy to love', 'Kids love it', 'A hit with early readers',
    'A white elephant favorite', 'A favourite', 'best-selling', 'a bestseller', 'top-rated', 'Top rated', 'hugely popular',
    'everyone knows it', 'Perfect for a group', 'a must-have', 'the best value', 'expert-picked', 'hand-picked']) {
    rejects([good({ blurb: `Holds coffee. ${phrase}.` })], /blurb makes a claim we cannot back/);
    rejects([good({ title: `${phrase} mug` })], /title makes a claim we cannot back/);
  }
  assert.deepEqual(validateRows([good({ blurb: 'For a coffee lover; lovely glaze; beat their best time; hitch-free.' })]), []);
  assert.deepEqual(validateRows([good({ title: 'Best of Mad Libs' })]), [], 'a product name with "best" in it is not a claim');
  assert.deepEqual(validateRows([good({ title: 'Monopoly Deal Card Game' })]), [], 'Monopoly Deal is the product name');
  rejects([good({ title: 'Monopoly Deal Card Game', blurb: 'A great deal.' })], /blurb makes a claim we cannot back \("deal"\)/);
});

test('rejects copy aimed at a child, and any second person in a toy blurb', () => {
  for (const line of ['Hey kids, ask your parents for this one.', 'Kids, look at this.', 'Calling all kids', 'Ask your mom for it.',
    'Ask a grown-up to order it.', "You'll love it.", 'You\u2019ll love the colors.']) {
    rejects([good({ blurb: line })], /blurb speaks to a child/);
    rejects([good({ title: `Mug. ${line}` })], /title speaks to a child/);
  }
  const toy = (over) => good({ lane: 'toys', ages: [3, 6], ...over });
  for (const line of ['Build what you like.', 'Your new favorite set.', "You're in charge."]) rejects([toy({ blurb: line })], /blurb speaks to a child/);
  assert.deepEqual(validateRows([toy({ title: 'Brown Bear, Brown Bear, What Do You See?', blurb: 'A picture book with a rhythm to read aloud.' })]), []);
  assert.deepEqual(validateRows([good({ blurb: 'Your coworker will use it every morning.' })]), [], 'adult voice outside toys');
});

test('rejects the final verifier\'s copy gaps: #1, award-winning, price words, "--", "elevate", "!" and "Kids:"', () => {
  for (const phrase of ['The #1 zester', 'Fans call it #1', 'An award-winning zester', 'Award winning', 'an award-winner']) {
    rejects([good({ blurb: `Holds coffee. ${phrase}.` })], /blurb makes a claim we cannot back/);
    rejects([good({ title: `${phrase} mug` })], /title makes a claim we cannot back/);
  }
  const PRICE = 'must not name a price, a sale or a discount';
  for (const text of ['On sale this week', 'now on-sale', 'Now 30% off', '30 % off', 'twenty percent off', 'Under 10 bucks', 'Costs ten dollars',
    'a twenty-five dollar limit', 'one hundred dollars', 'Costs 19.99 at checkout', '4.99']) {
    rejects([good({ title: `Mug ${text}` })], new RegExp(`title ${PRICE}`));
    rejects([good({ blurb: `Mug ${text}` })], new RegExp(`blurb ${PRICE}`));
    rejects([good({ interests: ['coffee', text] })], new RegExp(`interests\\[1\\] ${PRICE}`));
    rejects([good({ recipients: [text] })], new RegExp(`recipients\\[0\\] ${PRICE}`));
  }
  for (const field of ['title', 'blurb', 'interests', 'recipients']) {
    const text = 'Warm -- and big';
    rejects([good({ [field]: field === 'title' || field === 'blurb' ? text : [text] })], new RegExp(`${field}(?:\\[0\\])? must not contain an em or en dash, or "--"`));
  }
  for (const line of ['Elevate your kitchen.', 'An elevated mug.', 'It elevates any desk.', 'A sharp grater!', 'Wow!']) {
    rejects([good({ blurb: line })], /blurb uses "(?:!|elevat\w+)"; say it plainly/i);
    rejects([good({ title: `Mug ${line}` })], /title uses "(?:!|elevat\w+)"; say it plainly/i);
  }
  for (const line of ['Kids: build a fort.', 'Kids - build a fort.', 'Show this to a grown-up.', 'Show it to your parents.', 'Tell your dad.']) {
    rejects([good({ blurb: line })], /blurb speaks to a child/);
    rejects([good({ lane: 'gift-exchange', title: `Fort kit. ${line}` })], /title speaks to a child/);
  }
  assert.deepEqual(validateRows([good({
    title: 'Lodge 10.25-Inch Cast Iron Skillet, #10 envelope size',
    blurb: 'Holds 2.25 cups or 1.75 qt; for kids-size hands; a salesperson, Starbucks, ten pieces, 30% cotton.',
  })]), [], 'sizes, product numbers and ordinary words pass');
});

test('rejects the post-launch copy gaps: USD first, star ratings, "highly rated", "beloved", "best you can buy", invisible characters and minus signs', () => {
  for (const phrase of ['Highly rated', 'a highly-rated grater', '5-star', 'a 5 star mug', 'Five-star reviews', 'beloved by cooks',
    'the best grater you can buy', 'Best mug money can buy', 'the best zester on the market', 'highly\u00A0rated', 'highly\u2010rated',
    'a 5\u00A0star mug', 'a 5  star mug', 'a five\u2011star mug', '4.5-star', 'the best pan you can\u00A0buy', 'best pan on the  market',
    'best 10.5 inch pan you can buy', 'a 5\u2605 mug', 'rated \u2606\u2606\u2606']) {
    rejects([good({ blurb: `Holds coffee. ${phrase}.` })], /blurb makes a claim we cannot back/);
    rejects([good({ title: `${phrase} mug` })], /title makes a claim we cannot back/);
  }
  const PRICE = 'must not show a price', DASH = 'must not contain an em or en dash', HIDDEN = 'must not contain an invisible character';
  for (const [text, why] of [['USD 9', PRICE], ['usd9', PRICE], ['USD \uFF19', PRICE], ['USD: 9', PRICE], ['USD-9', PRICE], ['(USD) 9', PRICE],
    ['U.S.D. 9', PRICE], ['$\u200B9', HIDDEN], ['top\u200Brated', HIDDEN], ['soft\u00ADhyphen', HIDDEN], ['$\u034F9', HIDDEN], ['$\uFE0F9', HIDDEN],
    ['$\u31649', HIDDEN], ['$\u28009', HIDDEN], ['a \u2212 b', DASH], ['a \uFE63 b', DASH]]) {
    for (const field of ['title', 'blurb', 'interests', 'recipients']) {
      const value = field === 'title' || field === 'blurb' ? `Mug ${text}` : [text];
      rejects([good({ [field]: value })], new RegExp(`${field}(?:\\[0\\])? ${why}`));
    }
  }
  assert.deepEqual(validateRows([good({
    title: 'Star Wars Star Map Poster',
    blurb: 'Players pick a sushi card and pass the rest, building the best meal over three quick rounds.',
    interests: ['astronomy', 'USDA recipes'],
  })]), [], 'an ordinary "best", a star that is not a rating and USDA pass');
  assert.deepEqual(validateRows([good({ title: 'Five Star Spiral Notebook', blurb: 'Two stars and a moon on the cover. The best part: you can buy refills.' })]), [],
    'a brand name, stars that are not a rating and "best" in another clause pass');
});

test('one ASIN keeps one title across lanes', () => {
  rejects([good(), good({ lane: 'kitchen', title: 'A sturdy mug, 16 oz' })], /title differs from row 1, which links the same product/);
  assert.deepEqual(validateRows([good(), good({ lane: 'kitchen' })]), []);
});

test('checked_at may be at most one day after the build date', () => {
  const now = new Date('2026-12-01T23:00:00Z');
  assert.deepEqual(validateRows([good({ checked_at: '2026-12-02' })], [], now), []);
  const errors = validateRows([good({ checked_at: '2026-12-03' })], [], now);
  assert.ok(errors.some((e) => /checked_at 2026-12-03 is in the future \(the build date is 2026-12-01\)/.test(e)), errors.join('\n'));
  rejects([good({ checked_at: '2999-01-01' })], /checked_at 2999-01-01 is in the future/);
});

test('config: normal builds allow PENDING, release needs real tracking IDs', () => {
  const cfg = (tags) => ({ name: 'Test', baseUrl: 'https://gifts.example.com', tags });
  const pending = { default: 'PENDING', x: 'PENDING', reddit: 'PENDING' };
  const real = REAL;
  assert.deepEqual(validateConfig(cfg(pending)), []);
  assert.ok(validateConfig(cfg(pending), { release: true }).length === 3);
  assert.deepEqual(validateConfig(cfg(real), { release: true }), []);
  const t = real.default;
  for (const bad of [t.toUpperCase(), t.replace(/-2\d$/, '-30'), t.replace('-', ''), `${t}&x=1`, '']) {
    assert.ok(validateConfig(cfg({ ...real, x: bad }), { release: true }).some((e) => /tags\.x/.test(e)), bad);
  }
  assert.ok(validateConfig(cfg({ default: 'PENDING', x: 'PENDING' })).some((e) => /tags\.reddit is missing/.test(e)));
  assert.ok(validateConfig({ ...cfg(real), baseUrl: 'https://example.com/gifts' }).some((e) => /baseUrl/.test(e)));
  assert.ok(validateConfig({ ...cfg(real), baseUrl: 'http://example.com' }).some((e) => /baseUrl/.test(e)));
});
