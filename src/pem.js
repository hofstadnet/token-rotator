// GitHub gir appnøkkelen som PKCS#1 («BEGIN RSA PRIVATE KEY»), men WebCrypto tar bare PKCS#8. Pakker nøkkelen inn i
// PKCS#8-rammen (RFC 5208), så eieren slipper å konvertere den med openssl på PC-en.

const der = (tag, body) => {
  const n = body.length;
  const len = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff];
  const out = new Uint8Array(1 + len.length + n);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
};
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
// AlgorithmIdentifier for rsaEncryption (1.2.840.113549.1.1.1) med NULL
const RSA_ALG = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);

/** Gir PKCS#8 DER-bytes fra en PEM-nøkkel i PKCS#1- eller PKCS#8-format. */
export function pkcs8FromPem(pem) {
  // Uten regulære uttrykk over hele teksten, så en lang eller rar verdi ikke kan gjøre det tregt
  const text = String(pem);
  const rsa = text.includes('-----BEGIN RSA PRIVATE KEY-----');
  const label = rsa ? 'RSA PRIVATE KEY' : 'PRIVATE KEY';
  const begin = text.indexOf(`-----BEGIN ${label}-----`);
  const end = text.indexOf(`-----END ${label}-----`, begin + 1);
  if (begin < 0 || end < 0) throw new Error('ukjent nøkkelformat');
  const b64 = text.slice(begin + label.length + 16, end).split('').filter((c) => c > ' ').join('');
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (!rsa) return bytes;
  return der(0x30, cat(new Uint8Array([0x02, 0x01, 0x00]), RSA_ALG, der(0x04, bytes)));
}
