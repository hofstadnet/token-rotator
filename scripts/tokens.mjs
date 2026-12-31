// Lager tokenene for ett repo for hånd, fra tokens.json og med de samme reglene som fornyeren (src/spec.js og
// src/rotate.js): samme rettigheter og ressurser, sjekkene i «check», og at publiseringstokenene ikke når det som er
// beskyttet. Brukes første gang et repo settes opp, og når fornyeren står (docs/drift.md). Dette er eneste vei for hånd:
// repoene har ingen egen liste over tokenene lenger.
//
//   node scripts/tokens.mjs --repo status --account KONTO-ID            lager tokenene for repoet
//   node scripts/tokens.mjs --repo status --account KONTO-ID --tokens status-tofu,status-deploy
//   node scripts/tokens.mjs --repo status --plan                         viser bare hva som lages
//
// Oppstartstokenet (Account API Tokens Edit og Zone Read, utløp 1 dag) skrives inn skjult, eller står i CF_BOOT_TOKEN.
// Det lagres ikke. Verdiene legges rett i hemmelighetene i GitHub-miljøene med gh (logget inn som eieren) og skrives
// aldri ut. De gamle tokenene med samme navn står til fornyeren sletter dem, eller til de går ut.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cf } from '../src/cf.js';
import { validateSpec, daysOf } from '../src/spec.js';
import { buildPolicies, lookupTags, checkToken, secretValue } from '../src/rotate.js';

const ORG = 'hofstadnet';
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const repo = opt('repo');
const account = opt('account');
const only = (opt('tokens') || '').split(',').map((x) => x.trim()).filter(Boolean);
const plan = args.includes('--plan');
const die = (msg) => { console.error(msg); process.exit(1); };

const spec = validateSpec(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url), 'utf8')));
if (!repo) die('Mangler --repo (for eksempel --repo status).');
const mine = spec.tokens.filter((t) => t.repo === repo && (!only.length || only.includes(t.name)));
const unknown = only.filter((n) => !spec.tokens.some((t) => t.name === n && t.repo === repo));
if (unknown.length) die(`Står ikke i tokens.json for ${repo}: ${unknown.join(', ')}`);
if (!mine.length) die(`Ingen tokens for ${repo} i tokens.json.`);

const describe = (t) => t.policies.map((p) => `${p.scope}${p.workers ? ` (${p.workers.join(', ')})` : ''}: ${p.groups.join(', ')}`).join('; ');
console.log(`Tokenene for ${ORG}/${repo} fra tokens.json:`);
for (const t of mine) console.log(`  ${t.name}, ${daysOf(spec, t)} dager. ${describe(t)}. Til ${t.secrets.map((s) => `${s.env}/${s.name}`).join(', ')}`);
if (plan) process.exit(0);
if (!/^[0-9a-f]{32}$/.test(account || '')) die('Mangler --account med id-en til hovedkontoen (32 tegn).');

function hidden(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.startsWith(prompt)) rl.output.write(prompt); };
    rl.question(prompt, (v) => { rl.close(); process.stdout.write('\n'); resolve(v.trim()); });
  });
}
function setSecret(env, name, value) {
  const r = spawnSync('gh', ['secret', 'set', name, '--env', env, '--repo', `${ORG}/${repo}`], { input: value, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`fikk ikke lagt ${name} i miljøet ${env} (er gh logget inn, og finnes miljøet?)`);
}

let boot = process.env.CF_BOOT_TOKEN || await hidden('Oppstartstokenet (vises ikke): ');
if (!boot) die('Oppstartstokenet kan ikke være tomt.');
const api = cf(boot);
boot = null;
const wait = () => new Promise((r) => setTimeout(r, 5000));
const tries = 12;
const now = Date.now();
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

let failed = 0;
try {
  await api.get(`/accounts/${account}/tokens/verify`);
  const groups = (await api.get(`/accounts/${account}/tokens/permission_groups`)).result || [];
  let zoneId = '';
  if (mine.some((t) => t.policies.some((p) => p.scope === 'zone'))) {
    const zones = (await api.get(`/zones?name=${encodeURIComponent(spec.zone)}&account.id=${account}`)).result || [];
    if (zones.length !== 1) die(`Fant ikke sonen ${spec.zone} i kontoen (har oppstartstokenet Zone Read?).`);
    zoneId = zones[0].id;
  }
  const tags = mine.some((t) => t.policies.some((p) => p.scope === 'workers'))
    ? await lookupTags(spec, { api, groups, account, wait, tries, now })
    : null;
  for (const t of mine) {
    let made = null;
    let written = 0;
    try {
      const policies = buildPolicies(t, { groups, account, zoneId, bucket: spec.bucket, tags });
      made = (await api.call('POST', `/accounts/${account}/tokens`, { name: t.name, policies, expires_on: iso(now + daysOf(spec, t) * 864e5) })).result;
      await checkToken(spec, t, made.value, { account, zoneId, wait, tries });
      for (const s of t.secrets) { setSecret(s.env, s.name, await secretValue(s.from, made)); written++; }
      console.log(`  Laget ${t.name} og lagt det i ${t.secrets.length} hemmelighet(er).`);
    } catch (e) {
      failed++;
      console.error(`  ${t.name}: ${e.message}`);
      if (made && written === 0) { try { await api.call('DELETE', `/accounts/${account}/tokens/${made.id}`); console.error(`  Det nye ${t.name} er slettet igjen, og det gamle står urørt.`); } catch { console.error(`  Det nye ${t.name} kunne ikke slettes. Slett det i Cloudflare.`); } }
      else if (made) console.error(`  Noen hemmeligheter har fått det nye ${t.name}. Kjør skriptet igjen for dette tokenet.`);
    } finally { if (made) made.value = null; }
  }
} catch (e) { die(`Stoppet: ${e.message}`); }
console.log(failed ? `${failed} token(s) feilet.` : 'Ferdig. Slett oppstartstokenet i Cloudflare nå.');
process.exit(failed ? 1 : 0);
