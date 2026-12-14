// `.bridle/` holds the throwaway testnet keys and the contract address used by
// the CLI. It is git-ignored: judge runs generate their own keys.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NETWORK_PRESETS } from './chain.mjs';

export const DIR = resolve(process.cwd(), '.bridle');
export const CONFIG_PATH = resolve(DIR, 'config.json');
export const KEYS_PATH = resolve(DIR, 'keys.json');

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error('no .bridle/config.json — run `bridle init --contract <id> --token <id>` first');
  }
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
}

export function saveConfig(config) {
  writeJson(CONFIG_PATH, config);
}

export function loadKeys() {
  if (!existsSync(KEYS_PATH)) return null;
  return JSON.parse(readFileSync(KEYS_PATH, 'utf8'));
}

export function saveKeys(keys) {
  writeJson(KEYS_PATH, keys);
}

export function networkOf(config) {
  const preset = NETWORK_PRESETS[config.network] ?? NETWORK_PRESETS.testnet;
  return { ...preset, ...config };
}
