// Tilstanden i KV i fornyerens egen konto: hvilke token-id-er fornyeren har laget, når de går ut, og hvilke gamle som
// skal slettes når. Fornyerens eget token ligger kryptert med STATE_KEY (AES-GCM), fordi det byttes av fornyeren selv
// og ikke kan skrives tilbake som hemmelighet i Workeren uten et token som kan publisere.

const STATE = 'state/v1';
const SELF = 'self/v1';

const keyFrom = async (b64) => {
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error('STATE_KEY må være 32 byte i base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
};
const b64 = (u8) => btoa(String.fromCharCode(...u8));

export async function loadState(kv) {
  const s = await kv.get(STATE, 'json');
  return s && typeof s === 'object' ? { tokens: s.tokens || {}, runs: s.runs || [] } : { tokens: {}, runs: [] };
}
export const saveState = (kv, s) => kv.put(STATE, JSON.stringify(s));

// Journal per token: skrives rett etter at et nytt token er laget, og fjernes først når tilstanden er lagret. Stopper
// kjøringen midt i en fornying, viser journalen neste natt at et nytt token finnes som tilstanden ikke kjenner. Én nøkkel
// per token, fordi KV tillater høyst én skriving i sekundet til samme nøkkel.
const JOURNAL = 'inflight/v1/';
export const loadJournal = async (kv, name) => kv.get(JOURNAL + name, 'json');
export const saveJournal = (kv, name, j) => kv.put(JOURNAL + name, JSON.stringify(j));
export const clearJournal = (kv, name) => kv.delete(JOURNAL + name);

export async function loadSelf(kv, stateKey) {
  const s = await kv.get(SELF, 'json');
  if (!s?.ct) return null;
  const key = await keyFrom(stateKey);
  const iv = Uint8Array.from(atob(s.iv), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, Uint8Array.from(atob(s.ct), (c) => c.charCodeAt(0)));
  return new TextDecoder().decode(pt);
}
export async function saveSelf(kv, stateKey, value) {
  const key = await keyFrom(stateKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value)));
  await kv.put(SELF, JSON.stringify({ iv: b64(iv), ct: b64(ct) }));
}
