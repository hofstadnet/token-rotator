import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { run } from '../../src/rotate.js';
import { validateSpec } from '../../src/spec.js';
import { ACCOUNT, ZONE, DAY, SPEC, memKv, fakeCf, fakeGh } from './fakes.mjs';

const NOW = Date.parse('2027-03-01T03:17:00Z');
const STATE_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const envFor = (cfx, mode = 'on') => ({ MODE: mode, BOOT_TOKEN: cfx.self.value, STATE_KEY, ACCOUNT_ID: ACCOUNT, ZONE_ID: ZONE });
const deps = (cfx, gh, kv, now = NOW) => ({ fetch: cfx.fetch, gh, kv, now, wait: async () => {}, tries: 2 });
const named = (cfx, name) => [...cfx.tokens.values()].filter((t) => t.name === name);

test('lista i testene er gyldig', () => { validateSpec(SPEC); });

test('første kjøring lager alle tokenene og legger verdiene i miljøene', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, true, r.problems.join());
  assert.deepEqual(r.tokens.map((t) => t.result), ['renewed', 'renewed']);
  const deploy = named(cfx, 'demo-deploy')[0];
  assert.equal(gh.written.find((w) => w.name === 'CLOUDFLARE_DEPLOY_TOKEN').value, deploy.value);
  const state = named(cfx, 'demo-state-read')[0];
  assert.equal(gh.written.find((w) => w.name === 'R2_ACCESS_KEY_ID').value, state.id);
  assert.equal(gh.written.find((w) => w.name === 'R2_SECRET_ACCESS_KEY').value, createHash('sha256').update(state.value).digest('hex'));
  // Rettighetene er bare de fra lista, på riktige ressurser
  assert.deepEqual(deploy.policies.map((p) => Object.keys(p.resources)[0]), [`com.cloudflare.api.account.${ACCOUNT}`, `com.cloudflare.api.account.zone.${ZONE}`]);
  assert.equal(Date.parse(deploy.expires_on), NOW + 60 * DAY);
  assert.ok(Object.keys(named(cfx, 'demo-state-read')[0].policies[0].resources)[0].endsWith(`${ACCOUNT}_default_test-bucket`));
});

test('rapporten har aldri verdier eller id-er', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  const text = JSON.stringify(r);
  for (const t of cfx.tokens.values()) { assert.ok(!text.includes(t.value)); assert.ok(!text.includes(t.id)); }
});

test('ingenting skjer før det er under 30 dager igjen, og det gamle slettes først etter overlappen', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  const first = named(cfx, 'demo-deploy')[0];
  gh.written.length = 0;
  let r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 20 * DAY));
  assert.deepEqual(r.tokens.map((t) => t.result), ['ok', 'ok']);
  assert.equal(gh.written.length, 0);
  r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 31 * DAY));
  assert.equal(r.tokens[0].result, 'renewed');
  assert.equal(named(cfx, 'demo-deploy').length, 2, 'det gamle står i overlappen');
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 37 * DAY));
  assert.equal(named(cfx, 'demo-deploy').length, 2, 'fortsatt innenfor 7 dager');
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 38.1 * DAY));
  assert.deepEqual(named(cfx, 'demo-deploy').map((t) => t.id).includes(first.id), false, 'det gamle er slettet');
  assert.equal(named(cfx, 'demo-deploy').length, 1);
});

test('et token som ikke får svar på check, slettes igjen, og det gamle står urørt', async () => {
  const cfx = fakeCf({ now: NOW }); const kv = memKv();
  const old = cfx.mk('demo-deploy', [{ permission_groups: [{ id: 'g-scripts' }] }, { permission_groups: [{ id: 'g-routes' }] }], new Date(NOW + 10 * DAY).toISOString(), new Date(NOW - 50 * DAY).toISOString());
  // samme Cloudflare, men alle nye demo-deploy får 403 på check
  const cfy = { ...cfx, fetch: (u, i) => {
    const t = [...cfx.tokens.values()].find((x) => `Bearer ${x.value}` === i?.headers?.Authorization);
    if (t && t.name === 'demo-deploy' && t.id !== old.id && !String(u).includes('/tokens')) return Promise.resolve(new Response('{"success":false}', { status: 403 }));
    return cfx.fetch(u, i);
  } };
  const gh = fakeGh();
  const r = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfy, gh, kv));
  assert.equal(r.ok, false);
  assert.equal(r.tokens[0].result, 'failed');
  assert.match(r.problems[0], /får ikke svar/);
  assert.deepEqual(named(cfx, 'demo-deploy').map((t) => t.id), [old.id]);
  assert.equal(gh.written.length, 0);
});

test('feiler skrivingen halvveis, beholdes begge, og neste kjøring prøver på nytt', async () => {
  const cfx = fakeCf({ now: NOW }); const kv = memKv();
  const spec = { ...SPEC, tokens: [SPEC.tokens[1]] };
  const r1 = await run(spec, envFor(cfx), deps(cfx, fakeGh({ fail: ['demo/tofu-plan/R2_SECRET_ACCESS_KEY'] }), kv));
  assert.equal(r1.ok, false);
  assert.equal(named(cfx, 'demo-state-read').length, 1, 'det nye beholdes, fordi én hemmelighet alt har det');
  const gh = fakeGh();
  const r2 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r2.ok, true, r2.problems.join());
  assert.equal(gh.written.length, 2);
  assert.equal(named(cfx, 'demo-state-read').length, 2, 'det halvferdige slettes først etter overlappen');
});

test('fornyeren stopper hvis eget token har flere rettigheter enn å lage token', async () => {
  const cfx = fakeCf({ now: NOW, selfGroups: ['g-self', 'g-dns'] }); const gh = fakeGh(); const kv = memKv();
  const r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /flere rettigheter/);
  assert.equal(cfx.tokens.size, 1);
});

test('plan lager og sletter ingenting, off gjør ingenting', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const r = await run(SPEC, envFor(cfx, 'plan'), deps(cfx, gh, kv));
  assert.deepEqual(r.tokens.map((t) => t.result), ['planned', 'planned']);
  assert.equal(cfx.tokens.size, 1);
  const before = cfx.calls.length;
  const off = await run(SPEC, envFor(cfx, 'off'), deps(cfx, gh, kv));
  assert.equal(off.tokens.length, 0);
  assert.equal(cfx.calls.length, before);
});

test('fornyerens eget token byttes når det er under 60 dager igjen, og oppstartstokenet slettes', async () => {
  const cfx = fakeCf({ now: NOW, selfDaysLeft: 50 }); const gh = fakeGh(); const kv = memKv();
  const boot = cfx.self;
  const r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, true, r.problems.join());
  assert.equal(r.self.renewed, true);
  assert.equal(cfx.tokens.has(boot.id), false);
  const selfs = named(cfx, 'token-rotator');
  assert.equal(selfs.length, 1);
  assert.deepEqual(selfs[0].policies[0].permission_groups.map((g) => g.id), ['g-self']);
  // Neste kjøring bruker det nye fra KV, selv om BOOT_TOKEN er dødt
  const r2 = await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r2.ok, true, r2.problems.join());
  assert.ok(!kv.m.get('self/v1').includes(selfs[0].value), 'lagret kryptert');
});

test('ukjent rettighet gir feil for det tokenet, ikke de andre', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const spec = { ...SPEC, tokens: [{ ...SPEC.tokens[0], policies: [{ scope: 'account', groups: ['Finnes Ikke Write'] }] }, SPEC.tokens[1]] };
  const r = await run(spec, envFor(cfx), deps(cfx, gh, kv));
  assert.deepEqual(r.tokens.map((t) => t.result), ['failed', 'renewed']);
});

test('et eksisterende token med andre rettigheter enn lista fornyes ikke, og står urørt', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const old = cfx.mk('demo-deploy', [{ effect: 'allow', resources: {}, permission_groups: [{ id: 'g-scripts' }, { id: 'g-d1r' }] }], new Date(NOW + 5 * DAY).toISOString());
  const r = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'failed');
  assert.match(r.problems[0], /rettighetene i lista er ulike/);
  assert.deepEqual(named(cfx, 'demo-deploy').map((t) => t.id), [old.id]);
  const ok = await run({ ...SPEC, tokens: [{ ...SPEC.tokens[0], allow_rights_change: true }] }, envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.equal(ok.tokens[0].result, 'renewed');
});

test('et eksisterende token med samme rettigheter tas over, og det gamle slettes etter overlappen', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const old = cfx.mk('demo-deploy', [{ effect: 'allow', resources: {}, permission_groups: [{ id: 'g-scripts' }] }, { effect: 'allow', resources: {}, permission_groups: [{ id: 'g-routes' }] }], new Date(NOW + 100 * DAY).toISOString());
  const r = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'ok', 'over 30 dager igjen');
  const r2 = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv, NOW + 75 * DAY));
  assert.equal(r2.tokens[0].result, 'renewed');
  await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv, NOW + 83 * DAY));
  assert.equal(cfx.tokens.has(old.id), false);
});

test('ulike rettigheter meldes hver natt, også når det er lenge til fornyingen', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const old = cfx.mk('demo-deploy', [{ effect: 'allow', resources: {}, permission_groups: [{ id: 'g-scripts' }, { id: 'g-d1r' }] }], new Date(NOW + 200 * DAY).toISOString());
  const r = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'ok');
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /^demo-deploy: rettighetene i lista er ulike/);
  assert.ok(r.problems.some((p) => /^demo-deploy har i dag, men ikke i lista: \S/.test(p)), r.problems.join(' | '));
  assert.ok(r.problems.every((p) => !/[0-9a-f]{20,}/.test(p) && !p.includes('g-')), 'bare navn, ingen id-er');
  assert.deepEqual(named(cfx, 'demo-deploy').map((t) => t.id), [old.id]);
});

test('virker ikke tokenet i KV, tar et nytt oppstartstoken over, og tilstanden for de andre står (T19)', async () => {
  const cfx = fakeCf({ now: NOW, selfDaysLeft: 50 }); const gh = fakeGh(); const kv = memKv();
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv)); // egenrotasjon: det nye ligger i KV, oppstartstokenet er slettet
  const before = JSON.parse(kv.m.get('state/v1')).tokens;
  // Tokenet i KV blir ugyldig, og eieren lager et nytt oppstartstoken med setup.ps1
  for (const t of named(cfx, 'token-rotator')) cfx.tokens.delete(t.id);
  const boot = cfx.mk('token-rotator', [{ effect: 'allow', resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: '*' }, permission_groups: [{ id: 'g-self', name: 'Account API Tokens Write' }] }], new Date(NOW + 80 * DAY).toISOString());
  const env = { ...envFor(cfx), BOOT_TOKEN: boot.value };
  const r = await run(SPEC, env, deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r.ok, true, r.problems.join());
  assert.match(r.problems[0], /oppstartstokenet \(BOOT_TOKEN\) er tatt i bruk/);
  assert.deepEqual(Object.keys(JSON.parse(kv.m.get('state/v1')).tokens), Object.keys(before), 'tilstanden for tokenene er der');
  // Neste natt brukes det fra KV, som nå er oppstartstokenet, uten melding
  const r2 = await run(SPEC, { ...env, BOOT_TOKEN: undefined }, deps(cfx, gh, kv, NOW + 2 * DAY));
  assert.equal(r2.ok, true, r2.problems.join());
  assert.deepEqual(r2.problems, []);
});

test('et oppstartstoken med for mange rettigheter tas ikke i bruk når KV svikter', async () => {
  const cfx = fakeCf({ now: NOW, selfDaysLeft: 50 }); const gh = fakeGh(); const kv = memKv();
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  for (const t of named(cfx, 'token-rotator')) cfx.tokens.delete(t.id);
  const wide = cfx.mk('token-rotator', [{ effect: 'allow', resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: '*' }, permission_groups: [{ id: 'g-self' }, { id: 'g-dns' }] }], new Date(NOW + 80 * DAY).toISOString());
  const r = await run(SPEC, { ...envFor(cfx), BOOT_TOKEN: wide.value }, deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /flere rettigheter/);
});

test('et gammelt token som fortsatt brukes etter overlappen, slettes ikke, og rapporten sier fra (T18)', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  const first = named(cfx, 'demo-deploy')[0];
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 31 * DAY)); // dag 0: fornyet
  // Forbrukeren er ikke publisert på nytt og bruker det gamle på dag 7
  first.last_used_on = new Date(NOW + 38 * DAY).toISOString();
  let r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 38.1 * DAY)); // dag 7
  assert.ok(cfx.tokens.has(first.id), 'det gamle står');
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /fortsatt i bruk etter overlappen.*Publiser demo/.test(p) && p.length <= 200 && !p.includes(first.id)));
  // Dag 8: publisert, det gamle er ikke brukt på to dager, og slettes
  r = await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 40.2 * DAY));
  assert.ok(!cfx.tokens.has(first.id), 'det gamle er slettet');
  assert.ok(!r.problems.some((p) => /fortsatt i bruk/.test(p)));
});

test('to fornyinger på rad: det eldste sammenlignes med når det selv ble erstattet, ikke med den siste fornyingen (F17)', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv));
  const first = named(cfx, 'demo-deploy')[0];
  await run(SPEC, envFor(cfx), deps(cfx, gh, kv, NOW + 31 * DAY)); // første fornying: first erstattes
  // first brukes fortsatt (forbrukeren er ikke publisert på nytt), og så fornyes det igjen (prøve) før overlappen er over
  first.last_used_on = new Date(NOW + 37.5 * DAY).toISOString();
  const again = { ...SPEC, tokens: [{ ...SPEC.tokens[0], renew_test: 'to-pa-rad' }] };
  await run(again, envFor(cfx), deps(cfx, gh, kv, NOW + 37.8 * DAY));
  const r = await run(again, envFor(cfx), deps(cfx, gh, kv, NOW + 38.1 * DAY));
  assert.ok(cfx.tokens.has(first.id), 'det eldste står, fordi det er brukt etter at det ble erstattet');
  assert.ok(r.problems.some((p) => /fortsatt i bruk etter overlappen/.test(p)));
});

test('renew_test fornyer én gang med en gang, og ikke igjen neste natt', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const old = cfx.mk('demo-deploy', [{ effect: 'allow', resources: {}, permission_groups: [{ id: 'g-scripts' }] }, { effect: 'allow', resources: {}, permission_groups: [{ id: 'g-routes' }] }], new Date(NOW + 200 * DAY).toISOString());
  const spec = { ...SPEC, tokens: [{ ...SPEC.tokens[0], renew_test: 'prove-1' }] };
  validateSpec(spec);
  const r = await run(spec, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'renewed');
  const r2 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r2.tokens[0].result, 'ok');
  assert.equal(cfx.tokens.has(old.id), true, 'det gamle står til overlappen er over');
  await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 8 * DAY));
  assert.equal(cfx.tokens.has(old.id), false);
});

// Publiseringstokens som bare gjelder egne Workers (scope workers), og som ikke skal nå de beskyttede
const WSPEC = {
  ...SPEC,
  protected: ['konto'],
  tokens: [{ name: 'demo-deploy', repo: 'demo', check: ['/accounts/{account}/workers/scripts/demo/settings'], policies: [{ scope: 'workers', workers: ['demo', 'demo-jobs'], groups: ['Individual Workers Editor'] }], secrets: [{ env: 'production', name: 'CLOUDFLARE_DEPLOY_TOKEN', from: 'value' }] }],
};

test('scope workers: tokenet gjelder bare de Workers som står i lista, med taggen nestet under kontoen', async () => {
  validateSpec(WSPEC);
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const r = await run(WSPEC, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, true, r.problems.join());
  const t = named(cfx, 'demo-deploy')[0];
  assert.deepEqual(t.policies[0].resources, { [`com.cloudflare.api.account.${ACCOUNT}`]: { [`com.cloudflare.edge.worker.script.${'c'.repeat(32)}`]: '*', [`com.cloudflare.edge.worker.script.${'d'.repeat(32)}`]: '*' } });
  assert.deepEqual(t.policies[0].permission_groups, [{ id: 'g-wed' }]);
  // Oppslagstokenet er slettet igjen, og det prøvde at det nye ikke når den beskyttede
  assert.equal(named(cfx, 'token-rotator-lookup').length, 0);
  assert.ok(cfx.calls.some((c) => c.path.endsWith('/workers/scripts/konto/settings') && c.who === 'demo-deploy'));
});

test('når det nye tokenet den beskyttede Workeren, slettes det, og det gamle står urørt', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const spec = { ...WSPEC, tokens: [{ ...WSPEC.tokens[0], policies: [{ ...WSPEC.tokens[0].policies[0], workers: ['demo'] }] }] };
  // Cloudflare som ser bort fra ressursen og gir tilgang til alle Workers
  const wide = { ...cfx, fetch: (u, i) => {
    if (String(u).includes('/workers/scripts/') && cfx.tokens.size) {
      const t = [...cfx.tokens.values()].find((x) => `Bearer ${x.value}` === i?.headers?.Authorization);
      if (t?.name === 'demo-deploy') return Promise.resolve(new Response('{"success":true,"result":{}}', { status: 200 }));
    }
    return cfx.fetch(u, i);
  } };
  const r = await run(spec, envFor(cfx), deps(wide, gh, kv));
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /skal være stengt/);
  assert.equal(named(cfx, 'demo-deploy').length, 0);
  assert.equal(gh.written.length, 0);
});

test('finnes ikke Workeren, lages ikke tokenet', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const spec = { ...WSPEC, tokens: [{ ...WSPEC.tokens[0], policies: [{ ...WSPEC.tokens[0].policies[0], workers: ['demo', 'borte'] }] }] };
  const r = await run(spec, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /fant ikke Workeren borte/);
  assert.equal(named(cfx, 'demo-deploy').length, 0);
  assert.equal(named(cfx, 'token-rotator-lookup').length, 0);
});

test('renew_after: prøven venter til det andre tokenet har hatt sin prøve for et døgn siden', async () => {
  const cfx = fakeCf({ now: NOW }); const kv = memKv();
  const first = { ...WSPEC.tokens[0], name: 'pilot-deploy', secrets: [{ env: 'production', name: 'PILOT_TOKEN', from: 'value' }] };
  const base = { ...WSPEC, tokens: [first, WSPEC.tokens[0]] };
  await run(base, envFor(cfx), deps(cfx, fakeGh(), kv));
  const spec = { ...base, tokens: [{ ...first, renew_test: 'skille' }, { ...WSPEC.tokens[0], renew_test: 'skille', renew_after: 'pilot-deploy' }] };
  validateSpec(spec);
  let r = await run(spec, envFor(cfx), deps(cfx, fakeGh(), kv, NOW + 1 * DAY));
  assert.deepEqual(r.tokens.map((x) => x.result), ['renewed', 'ok']);
  r = await run(spec, envFor(cfx), deps(cfx, fakeGh(), kv, NOW + 1.5 * DAY));
  assert.deepEqual(r.tokens.map((x) => x.result), ['ok', 'ok'], 'ikke samme døgn');
  r = await run(spec, envFor(cfx), deps(cfx, fakeGh(), kv, NOW + 2 * DAY));
  assert.deepEqual(r.tokens.map((x) => x.result), ['ok', 'renewed']);
  r = await run(spec, envFor(cfx), deps(cfx, fakeGh(), kv, NOW + 3 * DAY));
  assert.deepEqual(r.tokens.map((x) => x.result), ['ok', 'ok'], 'bare én gang');
});

test('mange tokens på én natt: fornyeren holder seg under grensen for kall ut, og resten tas natten etter', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const many = Array.from({ length: 10 }, (_, i) => ({ ...SPEC.tokens[0], name: `demo-deploy-${i}` }));
  const spec = { ...SPEC, tokens: many };
  const counted = (budget) => (u, i) => { budget.left--; assert.ok(budget.left >= 0, 'over grensen'); return cfx.fetch(u, i); };
  const b1 = { left: 25 };
  const r1 = await run(spec, envFor(cfx), { ...deps(cfx, gh, kv), fetch: counted(b1), budget: b1 });
  assert.equal(r1.ok, true, r1.problems.join());
  const done1 = r1.tokens.filter((t) => t.result === 'renewed').length;
  assert.ok(done1 > 0 && done1 < 10, `fornyet ${done1}`);
  assert.ok(b1.left >= 1, 'det er igjen til rapporten');
  assert.deepEqual([...new Set(r1.tokens.filter((t) => t.result !== 'renewed').map((t) => t.result))], ['due']);
  let total = done1;
  for (let n = 1; n < 10 && total < 10; n++) {
    const b = { left: 25 };
    const r = await run(spec, envFor(cfx), { ...deps(cfx, gh, kv, NOW + n * DAY), fetch: counted(b), budget: b });
    assert.equal(r.ok, true, r.problems.join());
    total += r.tokens.filter((t) => t.result === 'renewed').length;
  }
  assert.equal(total, 10);
});

// F12 i vurderingen 31.12.2026: unntak for nye rettigheter skal ikke bli stående, og hele policyen sjekkes
const acc = { [`com.cloudflare.api.account.${ACCOUNT}`]: '*' };
const zone = { [`com.cloudflare.api.account.zone.${ZONE}`]: '*' };
const asListed = () => [{ effect: 'allow', resources: acc, permission_groups: [{ id: 'g-scripts' }] }, { effect: 'allow', resources: zone, permission_groups: [{ id: 'g-routes' }] }];
const byHand = () => [{ effect: 'allow', resources: acc, permission_groups: [{ id: 'g-scripts' }, { id: 'g-d1r' }] }];

test('allow_rights_change gjelder én fornying, og så slår sjekken inn igjen selv om det står i lista', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  cfx.mk('demo-deploy', byHand(), new Date(NOW + 5 * DAY).toISOString());
  const spec = { ...SPEC, tokens: [{ ...SPEC.tokens[0], allow_rights_change: true }] };
  validateSpec(spec);
  const r = await run(spec, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'renewed');
  // Neste natt: unntaket er brukt, og det sies fra om at det kan fjernes
  const r2 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.equal(r2.ok, true);
  assert.ok(r2.problems.some((p) => /allow_rights_change er brukt/.test(p)), r2.problems.join(' | '));
  // Endres tokenet for hånd igjen, meldes det, selv om flagget står i lista
  const cur = named(cfx, 'demo-deploy').at(-1);
  cur.policies = byHand();
  const r3 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 2 * DAY));
  assert.equal(r3.ok, false);
  assert.ok(r3.problems.some((p) => /rettighetene i lista er ulike/.test(p)), r3.problems.join(' | '));
  // Og ved fornying stopper det, i stedet for å godta endringen på nytt
  const r4 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 40 * DAY));
  assert.equal(r4.tokens[0].result, 'failed');
  // Et nytt unntak trenger et nytt navn
  const r5 = await run({ ...SPEC, tokens: [{ ...SPEC.tokens[0], allow_rights_change: 'ny-rett' }] }, envFor(cfx), deps(cfx, gh, kv, NOW + 41 * DAY));
  assert.equal(r5.tokens[0].result, 'renewed');
});

test('allow_rights_change med renew_test gjelder til prøven er gjort, og igjen med en ny prøve', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  cfx.mk('demo-deploy', byHand(), new Date(NOW + 200 * DAY).toISOString());
  const spec = (test) => ({ ...SPEC, tokens: [{ ...SPEC.tokens[0], allow_rights_change: true, renew_test: test }] });
  const r = await run(spec('skille-1'), envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'renewed');
  const r2 = await run(spec('skille-1'), envFor(cfx), deps(cfx, gh, kv, NOW + DAY));
  assert.ok(r2.problems.some((p) => /allow_rights_change er brukt/.test(p)));
  // Ny prøve med nye rettigheter (som i en senere overgang): unntaket gjelder igjen
  const cur = named(cfx, 'demo-deploy').at(-1);
  cur.policies = byHand();
  const r3 = await run(spec('skille-2'), envFor(cfx), deps(cfx, gh, kv, NOW + 2 * DAY));
  assert.equal(r3.tokens[0].result, 'renewed');
  assert.ok(!r3.problems.some((p) => /allow_rights_change er brukt/.test(p)));
});

test('samme rettigheter, men andre ressurser: meldes hver natt, og fornyingen lager tokenet fra lista', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  // Rettigheten for sonen gjelder her hele kontoen
  cfx.mk('demo-deploy', [{ effect: 'allow', resources: acc, permission_groups: [{ id: 'g-scripts' }] }, { effect: 'allow', resources: acc, permission_groups: [{ id: 'g-routes' }] }], new Date(NOW + 100 * DAY).toISOString());
  const one = { ...SPEC, tokens: [SPEC.tokens[0]] };
  const r = await run(one, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.tokens[0].result, 'ok');
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /andre ressurser enn lista/.test(p)), r.problems.join(' | '));
  assert.ok(r.problems.every((p) => !/[0-9a-f]{20,}/.test(p)), 'ingen id-er');
  const r2 = await run(one, envFor(cfx), deps(cfx, gh, kv, NOW + 75 * DAY));
  assert.equal(r2.tokens[0].result, 'renewed');
  const made = named(cfx, 'demo-deploy').at(-1);
  assert.deepEqual(made.policies.map((p) => p.resources), [acc, zone]);
});

test('samme policy som lista gir ingen melding, også med Workers og taggen i stedet for navnet', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  cfx.mk('demo-deploy', asListed(), new Date(NOW + 100 * DAY).toISOString());
  const r = await run({ ...SPEC, tokens: [SPEC.tokens[0]] }, envFor(cfx), deps(cfx, gh, kv));
  assert.equal(r.ok, true, r.problems.join(' | '));
  const w = { [`com.cloudflare.api.account.${ACCOUNT}`]: { [`com.cloudflare.edge.worker.script.${'c'.repeat(32)}`]: '*', [`com.cloudflare.edge.worker.script.${'d'.repeat(32)}`]: '*' } };
  const cw = fakeCf({ now: NOW });
  cw.mk('demo-deploy', [{ effect: 'allow', resources: w, permission_groups: [{ id: 'g-wed' }] }], new Date(NOW + 100 * DAY).toISOString());
  const rw = await run(WSPEC, envFor(cw), deps(cw, fakeGh(), memKv()));
  assert.equal(rw.ok, true, rw.problems.join(' | '));
  // Én Worker for mye: meldes
  const cx = fakeCf({ now: NOW });
  const w3 = { [`com.cloudflare.api.account.${ACCOUNT}`]: { ...w[`com.cloudflare.api.account.${ACCOUNT}`], [`com.cloudflare.edge.worker.script.${'e'.repeat(32)}`]: '*' } };
  cx.mk('demo-deploy', [{ effect: 'allow', resources: w3, permission_groups: [{ id: 'g-wed' }] }], new Date(NOW + 100 * DAY).toISOString());
  const rx = await run(WSPEC, envFor(cx), deps(cx, fakeGh(), memKv()));
  assert.ok(rx.problems.some((p) => /andre ressurser enn lista/.test(p)), rx.problems.join(' | '));
});

test('stopper kjøringen før tilstanden er lagret, fornyes tokenet på nytt neste natt, og ingenting blir borte', async () => {
  const cfx = fakeCf({ now: NOW }); const gh = fakeGh(); const kv = memKv();
  const spec = { ...SPEC, tokens: [SPEC.tokens[0]] };
  await run(spec, envFor(cfx), deps(cfx, gh, kv));
  const first = named(cfx, 'demo-deploy')[0];
  // Natt 2: fornyingen går, men kjøringen stopper før tilstanden lagres
  const broken = { ...kv, put: async (k, v) => { if (k === 'state/v1') throw new Error('stoppet'); return kv.put(k, v); } };
  await assert.rejects(run(spec, envFor(cfx), deps(cfx, gh, broken, NOW + 31 * DAY)));
  assert.equal(named(cfx, 'demo-deploy').length, 2, 'det nye finnes, og det gamle står');
  // Natt 3: journalen viser det, og tokenet fornyes på nytt
  const r = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 32 * DAY));
  assert.equal(r.tokens[0].result, 'renewed');
  assert.match(r.problems.join(), /stoppet midt i fornyingen/);
  assert.equal(named(cfx, 'demo-deploy').length, 3, 'alle beholdes i overlappen');
  const last = gh.written.filter((w) => w.name === 'CLOUDFLARE_DEPLOY_TOKEN').at(-1).value;
  assert.equal(last, named(cfx, 'demo-deploy').at(-1).value);
  assert.ok(![...kv.m.keys()].some((k) => k.startsWith('inflight/')), 'journalen er ryddet');
  // Etter overlappen er bare det siste igjen
  await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 40 * DAY));
  assert.deepEqual(named(cfx, 'demo-deploy').map((t) => t.id).includes(first.id), false);
  assert.equal(named(cfx, 'demo-deploy').length, 1);
  // En vanlig natt etterpå melder ingenting
  const r2 = await run(spec, envFor(cfx), deps(cfx, gh, kv, NOW + 41 * DAY));
  assert.equal(r2.ok, true, r2.problems.join());
});
