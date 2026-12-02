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
