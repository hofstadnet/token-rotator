import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSpec } from '../../src/spec.js';
import { SPEC } from './fakes.mjs';

const real = JSON.parse(readFileSync(new URL('../../tokens.json', import.meta.url)));
const clone = (o) => JSON.parse(JSON.stringify(o));

test('tokens.json er gyldig', () => { validateSpec(real); });

test('ingen token i lista kan lage token, endre medlemmer eller fakturering', () => {
  for (const g of ['Account API Tokens Write', 'API Tokens Write', 'Memberships Write', 'Billing Write']) {
    const s = clone(SPEC); s.tokens[0].policies[0].groups.push(g);
    assert.throws(() => validateSpec(s), /gis aldri videre/);
  }
});

test('levetiden kan ikke være over 90 dager, og det må være minst en uke å rette feil på', () => {
  const s = clone(SPEC); s.defaults.days = 120; assert.throws(() => validateSpec(s), /days/);
  const t = clone(SPEC); t.defaults.renew_days = 10; assert.throws(() => validateSpec(t), /7 dager/);
});

test('to tokens kan ikke skrive samme hemmelighet, og fornyerens eget navn er reservert', () => {
  const s = clone(SPEC); s.tokens[1].secrets[0] = { ...s.tokens[0].secrets[0] }; s.tokens[1].repo = 'demo';
  assert.throws(() => validateSpec(s), /skrives av to/);
  const t = clone(SPEC); t.tokens[0].name = 'token-rotator';
  assert.throws(() => validateSpec(t), /eget token/);
});

test('et token uten check stoppes, unntatt R2-nøklene', () => {
  const s = clone(SPEC); delete s.tokens[0].check;
  assert.throws(() => validateSpec(s), /check mangler/);
});

test('ingen token får skrive i alle Workers eller alle D1-databaser, og de beskyttede står ikke i noen', () => {
  const base = { self: 'token-rotator', zone: 'example.invalid', bucket: 'b-1', defaults: { days: 60, renew_days: 30, overlap_days: 7 }, protected: ['konto'] };
  const tok = (policies) => ({ ...base, tokens: [{ name: 'x-deploy', repo: 'x', check: ['/accounts/{account}/workers/scripts/x/settings'], policies, secrets: [{ env: 'production', name: 'CLOUDFLARE_DEPLOY_TOKEN', from: 'value' }] }] });
  for (const g of ['Workers Scripts Write', 'Workers Editor', 'Workers Admin', 'D1 Write', 'D1 Edit', 'Workers R2 Storage Write', 'Access: Identity Providers Write']) {
    assert.throws(() => validateSpec(tok([{ scope: 'account', groups: [g] }])), /gjelder hele kontoen/, g);
  }
  assert.throws(() => validateSpec(tok([{ scope: 'workers', workers: ['x', 'konto'], groups: ['Individual Workers Editor'] }])), /beskyttet/);
  assert.throws(() => validateSpec(tok([{ scope: 'workers', groups: ['Individual Workers Editor'] }])), /workers mangler/);
  validateSpec(tok([{ scope: 'workers', workers: ['x'], groups: ['Individual Workers Editor'] }, { scope: 'account', groups: ['D1 Read'] }]));
});

test('i tokens.json er Konto beskyttet, og alle publiseringstokens gjelder bare egne Workers', () => {
  assert.ok((real.protected || []).includes('hofstadnet-account'));
  for (const t of real.tokens.filter((x) => x.name.endsWith('-deploy'))) {
    assert.ok(t.policies.some((p) => p.scope === 'workers'), t.name);
  }
});

test('en beskyttet Worker kan bare stå i tokenet som eier den, og da alene', () => {
  const base = { ...clone(real), protected: ['vern'] };
  const tok = (extra) => ({ name: 'vern-deploy', repo: 'vern', check: ['/accounts/{account}/d1/database'], secrets: [{ env: 'production', name: 'CLOUDFLARE_DEPLOY_TOKEN', from: 'value' }], ...extra });
  const w = (workers) => [{ scope: 'workers', workers, groups: ['Individual Workers Editor'] }];
  const spec = (t) => ({ ...base, tokens: [t] });
  assert.throws(() => validateSpec(spec(tok({ policies: w(['vern']) }))), /beskyttet/);
  validateSpec(spec(tok({ owns: 'vern', policies: w(['vern']) })));
  assert.throws(() => validateSpec(spec(tok({ owns: 'vern', policies: w(['vern', 'annen']) }))), /bare den Workeren/);
  assert.throws(() => validateSpec(spec(tok({ owns: 'annen', policies: w(['annen']) }))), /owns må være/);
  const a = tok({ owns: 'vern', policies: w(['vern']) });
  const b = { ...a, name: 'vern-deploy-2', secrets: [{ env: 'production', name: 'OTHER_TOKEN', from: 'value' }] };
  assert.throws(() => validateSpec({ ...base, tokens: [a, b] }), /eies alt/);
});
