// Kryptering av hemmeligheter for GitHub-API-et: «sealed box» fra libsodium (crypto_box_seal). GitHub tar bare imot
// hemmeligheter kryptert med repoets eller miljøets offentlige nøkkel, så verdien finnes aldri i klartekst hos GitHub
// eller i loggene. Rene JS-biblioteker, fordi Workers ikke kan laste WebAssembly fra bytes (som libsodium.js gjør).
import nacl from 'tweetnacl';
import { blake2b } from 'blakejs';

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Krypterer value (tekst) for den offentlige nøkkelen (base64) og gir base64, som GitHub vil ha. */
export function seal(value, publicKeyB64) {
  const pk = unb64(publicKeyB64);
  if (pk.length !== nacl.box.publicKeyLength) throw new Error('ugyldig offentlig nøkkel');
  const msg = new TextEncoder().encode(value);
  const eph = nacl.box.keyPair();
  const nonceIn = new Uint8Array(64);
  nonceIn.set(eph.publicKey, 0);
  nonceIn.set(pk, 32);
  const nonce = blake2b(nonceIn, undefined, nacl.box.nonceLength);
  const box = nacl.box(msg, nonce, pk, eph.secretKey);
  eph.secretKey.fill(0);
  const out = new Uint8Array(32 + box.length);
  out.set(eph.publicKey, 0);
  out.set(box, 32);
  return b64(out);
}
