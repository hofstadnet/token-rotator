import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { pkcs8FromPem } from '../../src/pem.js';

test('PKCS#1 fra GitHub blir en PKCS#8-nøkkel WebCrypto kan signere med', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pkcs1 = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const key = await crypto.subtle.importKey('pkcs8', pkcs8FromPem(pkcs1), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const data = new TextEncoder().encode('hei');
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, data));
  assert.ok(verify('sha256', data, createPublicKey(privateKey), sig));
});

test('PKCS#8 går gjennom uendret', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const der = privateKey.export({ type: 'pkcs8', format: 'der' });
  assert.deepEqual(Buffer.from(pkcs8FromPem(pem)), der);
});
