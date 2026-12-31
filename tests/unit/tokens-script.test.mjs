// scripts/tokens.mjs: den manuelle veien leser bare tokens.json. --plan viser hva som lages, uten nett.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const run = (...a) => spawnSync(process.execPath, ['scripts/tokens.mjs', ...a], { encoding: 'utf8', env: { ...process.env, CF_BOOT_TOKEN: '' } });

test('--plan viser tokenene for repoet med rettighetene fra tokens.json', () => {
  const r = run('--repo', 'airspace', '--plan');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /airspace-deploy, 60 dager\. workers \(hofstadnet-airspace\): Individual Workers Editor; account: D1 Read/);
  assert.doesNotMatch(r.stdout, /Workers Scripts Write|D1 Write/);
});

test('ukjent repo eller token stopper før noe lages', () => {
  assert.equal(run('--repo', 'finnes-ikke', '--plan').status, 1);
  const r = run('--repo', 'status', '--tokens', 'wx-deploy', '--plan');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Står ikke i tokens.json for status: wx-deploy/);
  assert.match(run('--repo', 'status').stderr, /Mangler --account/);
});
