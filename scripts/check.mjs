// Kontrollerer tokens.json med samme regler som Workeren (src/spec.js), og at ingen fil i repoet har noe som ligner
// en tokenverdi, en privat nøkkel eller en ekte konto-id. Kjøres i CI og før hver pull request.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { validateSpec } from '../src/spec.js';

validateSpec(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

const SKIP = new Set(['node_modules', '.git', '.wrangler', 'package-lock.json']);
const BAD = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/]{40}/, 'privat nøkkel'],
  [/\b(?:cfat|cfut|cfk|ghs|ghp|github_pat)_[A-Za-z0-9_]{20,}/, 'tokenverdi'],
  [/(?<![0-9a-f])(?!0{32})[0-9a-f]{32}(?![0-9a-f])/, 'mulig konto-, sone- eller KV-id'],
];
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { if (SKIP.has(f)) continue; const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
walk(new URL('..', import.meta.url).pathname);
let bad = 0;
for (const f of files) {
  if (f.includes('/tests/')) continue;
  const text = readFileSync(f, 'utf8');
  for (const [re, what] of BAD) if (re.test(text)) { console.error(`${f}: ${what}`); bad++; }
}
// Windows PowerShell 5.1 leser skript uten BOM som ANSI, så æøå ødelegger skriptet
for (const f of files.filter((x) => x.endsWith('.ps1'))) {
  const b = readFileSync(f);
  if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) { console.error(`${f}: mangler UTF-8 BOM (Windows PowerShell leser æøå feil)`); bad++; }
}
if (bad) process.exit(1);
console.log(`tokens.json er gyldig, og ${files.length} filer er sjekket.`);
