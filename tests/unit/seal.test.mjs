import test from 'node:test';
import assert from 'node:assert/strict';
import sodium from 'libsodium-wrappers';
import { seal } from '../../src/seal.js';

test('sealed box kan åpnes av libsodium med den hemmelige nøkkelen', async () => {
  await sodium.ready;
  const kp = sodium.crypto_box_keypair();
  const pkB64 = sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL);
  const value = 'oppdiktet-verdi-æøå-' + 'x'.repeat(100);
  const sealed = seal(value, pkB64);
  const opened = sodium.crypto_box_seal_open(sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL), kp.publicKey, kp.privateKey);
  assert.equal(new TextDecoder().decode(opened), value);
});

test('to krypteringer av samme verdi er ulike', async () => {
  await sodium.ready;
  const kp = sodium.crypto_box_keypair();
  const pk = sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL);
  assert.notEqual(seal('a', pk), seal('a', pk));
});

test('feil lengde på nøkkelen stoppes', () => {
  assert.throws(() => seal('a', btoa('kort')), /ugyldig/);
});
