#!/usr/bin/env node
// Fetches each catalog ASIN's product photo links from Amazon's Creators API into a file for build.mjs --images.
// Amazon allows keeping an image's link for 24 hours and never the image, so the file lives outside the repo and a
// build takes it only while fresh. The client id and secret come from the environment only.
// Usage: CREATORS_CLIENT_ID=... CREATORS_CLIENT_SECRET=... node tools/creators-images.mjs --catalog <dir> --out <file>
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadCatalog, validateRows } from '../build.mjs';
import { checkEntry } from '../src/images.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_URL = 'https://api.amazon.com/auth/o2/token';
const ITEMS_URL = 'https://creatorsapi.amazon/catalog/v1/getItems';
const MARKETPLACE = 'www.amazon.com';
const BATCH = 10; // getItems takes at most 10 ASINs
const GAP_MS = 1000; // Amazon's limit: 1 request per second
const BACKOFF_MS = [2000, 4000, 8000]; // the wait before each retry after a 429
const EARLY_MS = 5 * 60 * 1000; // a token this close to its expiry is replaced

// Errors name the step and the HTTP status only: a response body, or a parse error quoting one, can echo the secret
// or the token. A redirect is an error, since fetch would send the body, secret included, again to a 307 or 308's
// target.
async function post(fetch, url, headers, body, what) {
  try {
    return await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'error' });
  } catch (e) {
    const code = e?.cause?.code;
    throw new Error(`${what}: network error${typeof code === 'string' && /^[A-Z_]+$/.test(code) ? ` (${code})` : ''}`);
  }
}
async function readJson(res, what) {
  try { return await res.json(); } catch { throw new Error(`${what}: the response is not JSON`); }
}
const size = (s) => s && { url: s.url, width: s.width, height: s.height };

// Returns { file: { fetched_at, partnerTag, items, missing }, dropped }. fetch, now (ms) and sleep (ms) are passed
// in so tests never reach the network or the clock.
export async function fetchImages({ asins, clientId, clientSecret, partnerTag, fetch, now, sleep, log = () => {} }) {
  let token = null;
  let expires = 0;
  const auth = async () => {
    if (token && now() < expires - EARLY_MS) return token;
    const body = { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: 'creatorsapi::default' };
    const res = await post(fetch, TOKEN_URL, {}, body, 'token request');
    if (!res.ok) throw new Error(`token request: HTTP ${res.status}`);
    const data = await readJson(res, 'token request');
    if (typeof data?.access_token !== 'string' || !data.access_token || !(data.expires_in > 0)) {
      throw new Error('token request: the response has no access_token or expires_in');
    }
    token = data.access_token;
    expires = now() + data.expires_in * 1000;
    return token;
  };

  const batches = [];
  for (let i = 0; i < asins.length; i += BATCH) batches.push(asins.slice(i, i + BATCH));
  const fetchedAt = new Date(now()).toISOString(); // before the first request, so the file never looks younger
  const items = {};
  let dropped = 0;
  let last = -Infinity;
  for (const [n, batch] of batches.entries()) {
    const what = `getItems batch ${n + 1} of ${batches.length}`;
    const body = { itemIds: batch, itemIdType: 'ASIN', marketplace: MARKETPLACE, partnerTag, resources: ['images.primary.medium', 'images.primary.large'] };
    let res;
    for (let retry = 0; ; retry++) {
      const headers = { Authorization: `Bearer ${await auth()}`, 'x-marketplace': MARKETPLACE };
      const wait = last + GAP_MS - now();
      if (wait > 0) await sleep(wait);
      last = now();
      res = await post(fetch, ITEMS_URL, headers, body, what);
      if (res.status !== 429) break;
      if (retry === BACKOFF_MS.length) throw new Error(`${what}: HTTP 429 after ${retry} retries`);
      log(`${what}: HTTP 429, retrying in ${BACKOFF_MS[retry] / 1000} s`);
      await sleep(BACKOFF_MS[retry]);
    }
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    const data = await readJson(res, what);
    const asked = new Set(batch);
    let bad = 0;
    for (const it of Array.isArray(data?.itemsResult?.items) ? data.itemsResult.items : []) {
      const primary = it?.images?.primary;
      if (typeof it?.asin === 'string' && asked.has(it.asin) && !primary) continue; // no photo: listed as missing
      const entry = primary && { medium: size(primary.medium), large: size(primary.large) };
      if (typeof it?.asin !== 'string' || !asked.has(it.asin) || Object.hasOwn(items, it.asin) || checkEntry(entry)) {
        bad++;
        continue;
      }
      items[it.asin] = entry;
    }
    dropped += bad;
    log(`${what}: ${batch.filter((a) => Object.hasOwn(items, a)).length} of ${batch.length} with a photo, ${bad} dropped`);
  }
  return { file: { fetched_at: fetchedAt, partnerTag, items, missing: asins.filter((a) => !Object.hasOwn(items, a)) }, dropped };
}

// A reader never sees half a file: write beside it, then rename over it. The temp file must be new, so a link
// planted at its name is never followed.
export function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
  fs.renameSync(tmp, file);
}

// Whether file lands outside the repo, read where the disk puts it: the nearest folder on its path that exists is
// resolved through links, and case is ignored, as on macOS's disks. Anything unreadable counts as inside.
export function outsideRepo(file, root = ROOT) {
  try {
    const rest = [];
    let dir = path.resolve(file);
    for (;;) {
      try {
        fs.lstatSync(dir);
        break;
      } catch (e) {
        if (e.code !== 'ENOENT' || path.dirname(dir) === dir) throw e;
        rest.unshift(path.basename(dir));
        dir = path.dirname(dir);
      }
    }
    const real = path.join(fs.realpathSync(dir), ...rest).toLowerCase();
    const rel = path.relative(fs.realpathSync(root).toLowerCase(), real);
    return rel === '..' || rel.startsWith(`..${path.sep}`);
  } catch {
    return false;
  }
}

async function main() {
  const fail = (msg) => { console.error(msg); process.exit(1); };
  const { values } = parseArgs({ options: { catalog: { type: 'string', default: path.join(ROOT, 'catalog') }, out: { type: 'string' } } });
  if (!values.out) fail('Usage: node tools/creators-images.mjs --catalog <dir> --out <file outside the repo>');
  const out = path.resolve(values.out);
  if (!outsideRepo(out)) fail(`--out ${out} is inside the repo; image links may be kept for 24 hours only, so write it outside`);
  const { CREATORS_CLIENT_ID: clientId, CREATORS_CLIENT_SECRET: clientSecret } = process.env;
  if (!clientId || !clientSecret) fail('Set CREATORS_CLIENT_ID and CREATORS_CLIENT_SECRET in the environment.');
  const catalog = loadCatalog(path.resolve(values.catalog));
  const errors = [...catalog.errors, ...validateRows(catalog.rows, catalog.labels)];
  if (errors.length) fail(`The catalog has ${errors.length} error(s):\n${errors.map((e) => `  ${e}`).join('\n')}`);
  const partnerTag = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8')).tags?.default;
  if (typeof partnerTag !== 'string' || !/^[a-z0-9]+-2[0-9]$/.test(partnerTag)) fail('site.config.json tags.default is not a tracking ID');
  const asins = [...new Set(catalog.rows.map((r) => r.asin))];
  try {
    const { file, dropped } = await fetchImages({
      asins, clientId, clientSecret, partnerTag, fetch: globalThis.fetch, now: Date.now,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: (line) => console.log(line),
    });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    writeAtomic(out, file);
    console.log(`Wrote photos for ${Object.keys(file.items).length} of ${asins.length} ASINs to ${out} (${file.missing.length} without one, ${dropped} entries dropped)`);
  } catch (e) {
    fail(`creators-images: ${e.message}`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
