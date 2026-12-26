// Kall mot Cloudflare-API-et i hovedkontoen. Feilmeldinger har bare metode, sti og Cloudflares feilkode, aldri
// tokenverdier eller svar som kan inneholde dem.

export const API = 'https://api.cloudflare.com/client/v4';

export class CfError extends Error {
  constructor(method, path, status, code) {
    super(`Cloudflare ${method} ${path.replace(/[0-9a-f]{32}/g, ':id')}: ${status}${code ? ` (${code})` : ''}`);
    this.status = status;
  }
}

export function cf(token, { fetch: f = fetch } = {}) {
  async function call(method, path, body) {
    const res = await f(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* tomt svar */ }
    if (!res.ok || json?.success === false) throw new CfError(method, path, res.status, json?.errors?.[0]?.code);
    return json;
  }
  return {
    call,
    get: (p) => call('GET', p),
    /** Alle sidene av en liste. */
    async all(p) {
      const out = [];
      for (let page = 1; page <= 20; page++) {
        const j = await call('GET', `${p}${p.includes('?') ? '&' : '?'}per_page=50&page=${page}`);
        out.push(...(j.result || []));
        const info = j.result_info;
        if (!info || page * (info.per_page || 50) >= (info.total_count ?? 0)) break;
      }
      return out;
    },
  };
}

/** SHA-256 som hex: R2-hemmeligheten for et token er SHA-256 av verdien. */
export async function sha256hex(s) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}
