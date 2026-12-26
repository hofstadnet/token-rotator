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
