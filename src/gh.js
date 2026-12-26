// GitHub-appen som skriver hemmelighetene. Appen har bare «Environments: write» (og «Metadata: read», som GitHub
// krever), er installert bare på repoene i lista, og kan ikke lese hemmeligheter, bare overskrive dem. Tokenet fra
// appen lever én time og ber bare om repoene i lista.
import { pkcs8FromPem } from './pem.js';
import { seal } from './seal.js';

const API = 'https://api.github.com';
const b64url = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));

export class GhError extends Error {
  constructor(method, path, status) { super(`GitHub ${method} ${path}: ${status}`); this.status = status; }
}

export async function appJwt(appId, pem, now = Date.now()) {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8FromPem(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000) - 60;
  const data = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iat, exp: iat + 540, iss: String(appId) })}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(data)));
  return `${data}.${b64url(sig)}`;
}

export function gh({ appId, key, org, repos, fetch: f = fetch, now }) {
  let token = null;
  async function call(method, path, body, auth) {
    const res = await f(API + path, {
      method,
      headers: {
        Authorization: `Bearer ${auth || token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'hofstadnet-token-rotator',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new GhError(method, path, res.status);
    return res.status === 204 ? null : res.json().catch(() => null);
  }
  async function login() {
    const jwt = await appJwt(appId, key, now);
    const inst = await call('GET', `/orgs/${org}/installation`, null, jwt);
    const t = await call('POST', `/app/installations/${inst.id}/access_tokens`, { repositories: repos, permissions: { environments: 'write' } }, jwt);
    token = t.token;
  }
  return {
    login,
    /** Skriver en hemmelighet i et miljø, kryptert med miljøets offentlige nøkkel. */
    async setEnvSecret(repo, env, name, value) {
      if (!token) await login();
      const base = `/repos/${org}/${repo}/environments/${encodeURIComponent(env)}/secrets`;
      const pk = await call('GET', `${base}/public-key`);
      await call('PUT', `${base}/${name}`, { encrypted_value: seal(value, pk.key), key_id: pk.key_id });
    },
    /** Finnes hemmeligheten? Brukes bare i planen, verdien kan ikke leses. */
    async hasEnvSecret(repo, env, name) {
      if (!token) await login();
      try { await call('GET', `/repos/${org}/${repo}/environments/${encodeURIComponent(env)}/secrets/${name}`); return true; }
      catch (e) { if (e.status === 404) return false; throw e; }
    },
  };
}
