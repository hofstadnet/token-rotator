// Rapporten til Status etter hver kjøring: navn, datoer og resultat, aldri verdier eller id-er. Signert med HMAC
// (REPORT_KEY, delt med Status), fordi fornyeren ligger i en annen konto og ikke kan bruke service binding.
// Status varsler på e-post når en kjøring feiler, og når det ikke har kommet noen på to døgn.

export async function sign(key, body, ts) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${ts}.${body}`)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sendReport(report, { url, key, fetch: f = fetch, now = Date.now() }) {
  const body = JSON.stringify(report);
  const ts = String(Math.floor(now / 1000));
  const res = await f(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rotation-Timestamp': ts, 'X-Rotation-Signature': await sign(key, body, ts) },
    body,
  });
  if (!res.ok) throw new Error(`Status svarte ${res.status}`);
}
