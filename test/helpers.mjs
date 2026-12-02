// Shared by the test files: builds the fixture catalog into a temp folder. Holds no tests of its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../build.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES = path.join(ROOT, 'test', 'fixtures');
export const CONFIG_PATH = path.join(ROOT, 'site.config.json');

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gift-site-test-'));

export function writeConfig(dir, tags) {
  const config = { ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')), tags };
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
}

export function buildFixtures(configPath = CONFIG_PATH) {
  const dir = tmpDir();
  const out = path.join(dir, 'dist');
  return { ...build({ catalogDir: FIXTURES, configPath, outDir: out }), out, dir };
}

export function walk(dir) {
  return fs.readdirSync(dir, { recursive: true })
    .map((f) => path.join(dir, f))
    .filter((f) => fs.statSync(f).isFile());
}
