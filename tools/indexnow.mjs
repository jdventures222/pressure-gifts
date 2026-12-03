#!/usr/bin/env node
// Tells IndexNow (Bing, Yandex and the other engines that share it) which of our pages changed, by the JSON form on
// indexnow.org: one POST to https://api.indexnow.org/indexnow with host, key, keyLocation and urlList. Run it at
// publish time only, after the deploy is live, since the engines fetch the key file from the live site.
// Usage: node tools/indexnow.mjs [--config site.config.json] [--sitemap dist/sitemap.xml] [url ...]
//   With no url, it sends every <loc> in the sitemap. Every URL must be on the site's baseUrl. The key is the one
//   static/<32 hex>.txt file, which the build copies to the site root.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENDPOINT = 'https://api.indexnow.org/indexnow';

export function readKey(staticDir = path.join(ROOT, 'static')) {
  const keys = fs.readdirSync(staticDir).filter((f) => /^[0-9a-f]{32}\.txt$/.test(f));
  if (keys.length !== 1) throw new Error(`expected one <32 hex>.txt key file in ${staticDir}, found ${keys.length}`);
  const key = keys[0].slice(0, 32);
  if (fs.readFileSync(path.join(staticDir, keys[0]), 'utf8').trim() !== key) throw new Error(`${keys[0]} does not hold its own key`);
  return key;
}

export const sitemapUrls = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

// Builds the request and sends it with fetchFn. Returns the HTTP status; 200 and 202 mean IndexNow took the list.
export async function submit({ baseUrl, key, urls, fetchFn = fetch }) {
  const site = new URL(baseUrl);
  if (!urls.length) throw new Error('no URLs to send');
  if (urls.length > 10000) throw new Error('IndexNow takes at most 10,000 URLs a request');
  for (const u of urls) {
    let x;
    try { x = new URL(u); } catch { throw new Error(`not a URL: ${u}`); }
    if (x.origin !== site.origin) throw new Error(`not on ${site.origin}: ${u}`);
  }
  const res = await fetchFn(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: site.host, key, keyLocation: `${site.origin}/${key}.txt`, urlList: urls }),
  });
  return res.status;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: path.join(ROOT, 'site.config.json') },
      sitemap: { type: 'string', default: path.join(ROOT, 'dist', 'sitemap.xml') },
    },
  });
  try {
    const { baseUrl } = JSON.parse(fs.readFileSync(values.config, 'utf8'));
    const urls = positionals.length ? positionals : sitemapUrls(fs.readFileSync(values.sitemap, 'utf8'));
    const status = await submit({ baseUrl, key: readKey(), urls });
    console.log(`IndexNow answered ${status} for ${urls.length} URL(s)`);
    process.exit(status === 200 || status === 202 ? 0 : 1);
  } catch (e) {
    console.error(`indexnow: ${e.message}`);
    process.exit(1);
  }
}
