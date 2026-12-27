/* ------------------------------------------------------------------
   Tiny zero-dependency .env loader.
   Reads <project>/.env (if present) and copies any keys that are not
   already defined in process.env. Values may be quoted.
   ------------------------------------------------------------------ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const ENV_FILE = path.join(ROOT_DIR, '.env');

let loaded = false;

export function loadEnv() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(ENV_FILE)) return;
    const text = fs.readFileSync(ENV_FILE, 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch (e) {
    console.warn('[env] could not read .env:', e.message);
  }
}

loadEnv();
