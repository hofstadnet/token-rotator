// Oppdiktet Cloudflare-API og GitHub for testene. Ingen ekte kontoer, id-er eller adresser.
export const ACCOUNT = 'a'.repeat(32);
export const ZONE = 'b'.repeat(32);
export const DAY = 864e5;

export function memKv() {
  const m = new Map();
  return {
    m,
    async get(k, type) { const v = m.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
  };
}

export const GROUPS = [
  { id: 'g-self', name: 'Account API Tokens Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'g-scripts', name: 'Workers Tail Read', scopes: ['com.cloudflare.api.account'] },
  { id: 'g-routes', name: 'Workers Routes Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'g-d1r', name: 'D1 Read', scopes: ['com.cloudflare.api.account'] },
  { id: 'g-r2r', name: 'Workers R2 Storage Bucket Item Read', scopes: ['com.cloudflare.edge.r2.bucket'] },
  { id: 'g-dns', name: 'DNS Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'g-sread', name: 'Workers Scripts Read', scopes: ['com.cloudflare.api.account'] },
  { id: 'g-wed', name: 'Individual Workers Editor', scopes: ['com.cloudflare.edge.worker.script'] },
];
/** Workers i det oppdiktede Cloudflare: navn og tag. */
export const SCRIPTS = [{ id: 'demo', tag: 'c'.repeat(32) }, { id: 'demo-jobs', tag: 'd'.repeat(32) }, { id: 'konto', tag: 'e'.repeat(32) }];
const tagsOf = (t) => (t.policies || []).flatMap((p) => Object.values(p.resources || {}).flatMap((v) => (v && typeof v === 'object' ? Object.keys(v) : [])));
const hasGroup = (t, id) => (t.policies || []).some((p) => (p.permission_groups || []).some((g) => g.id === id));

/** Et lite Cloudflare med tokens i minnet. opts.failCheck: navn på tokens som ikke får svar på check. */
export function fakeCf({ now, selfGroups = ['g-self'], failCheck = [], selfDaysLeft = 80 } = {}) {
  let n = 0;
  const tokens = new Map();
  const mk = (name, policies, expires_on, issued_on = new Date(now).toISOString()) => {
    const id = `t${String(++n).padStart(31, "0")}`;
    const value = `verdi-${n}-${name}`;
    tokens.set(id, { id, name, policies, expires_on, issued_on, value });
    return tokens.get(id);
  };
  const self = mk('token-rotator', [{ effect: 'allow', resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: '*' }, permission_groups: selfGroups.map((id) => ({ id, name: GROUPS.find((g) => g.id === id).name })) }], new Date(now + selfDaysLeft * DAY).toISOString());
  const calls = [];
  const byValue = (auth) => [...tokens.values()].find((t) => `Bearer ${t.value}` === auth);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const who = byValue(init.headers?.Authorization);
    calls.push({ method, path: u.pathname, who: who?.name });
    if (!who) return json(401, { success: false, errors: [{ code: 1000 }] });
    const p = u.pathname.replace('/client/v4', '');
    const base = `/accounts/${ACCOUNT}/tokens`;
    if (p === `${base}/verify`) return json(200, { success: true, result: { id: who.id, status: 'active' } });
    if (p === `${base}/permission_groups`) return json(200, { success: true, result: GROUPS });
    if (p === base && method === 'GET') {
      const list = [...tokens.values()].map(({ value, ...t }) => t);
      return json(200, { success: true, result: list, result_info: { per_page: 50, total_count: list.length } });
    }
    if (p === base && method === 'POST') {
      if (who.name !== 'token-rotator') return json(403, { success: false });
      const b = JSON.parse(init.body);
      const t = mk(b.name, b.policies, b.expires_on);
      return json(200, { success: true, result: { id: t.id, value: t.value, name: t.name } });
    }
    const m = p.match(new RegExp(`^${base}/([^/]+)$`));
    if (m && method === 'GET') { const { value, ...t } = tokens.get(m[1]) || {}; return t.id ? json(200, { success: true, result: t }) : json(404, { success: false }); }
    if (m && method === 'DELETE') { tokens.delete(m[1]); return json(200, { success: true, result: { id: m[1] } }); }
    // check-kallene
    if (failCheck.includes(who.name)) return json(403, { success: false, errors: [{ code: 9109 }] });
    if (p === `/accounts/${ACCOUNT}/workers/scripts`) {
      if (!hasGroup(who, 'g-sread') && !hasGroup(who, 'g-scripts')) return json(403, { success: false });
      return json(200, { success: true, result: SCRIPTS, result_info: { per_page: 50, total_count: SCRIPTS.length } });
    }
    const w = p.match(new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/([^/]+)/`));
    if (w) {
      const s = SCRIPTS.find((x) => x.id === w[1]);
      const ok = s && (hasGroup(who, 'g-scripts') || tagsOf(who).includes(`com.cloudflare.edge.worker.script.${s.tag}`));
      return ok ? json(200, { success: true, result: {} }) : json(403, { success: false, errors: [{ code: 10000 }] });
    }
    return json(200, { success: true, result: [] });
  }
  return { fetch, tokens, calls, self, mk };
}

export function fakeGh({ fail = [] } = {}) {
  const written = [];
  return {
    written,
    async setEnvSecret(repo, env, name, value) {
      if (fail.includes(`${repo}/${env}/${name}`)) { const e = new Error(`GitHub PUT ${repo}: 403`); e.status = 403; throw e; }
      written.push({ repo, env, name, value });
    },
  };
}

export const SPEC = {
  self: 'token-rotator', zone: 'example.invalid', bucket: 'test-bucket',
  defaults: { days: 60, renew_days: 30, overlap_days: 7 },
  tokens: [
    { name: 'demo-deploy', repo: 'demo', check: ['/accounts/{account}/workers/scripts'], policies: [{ scope: 'account', groups: ['Workers Tail Read'] }, { scope: 'zone', groups: ['Workers Routes Write'] }], secrets: [{ env: 'production', name: 'CLOUDFLARE_DEPLOY_TOKEN', from: 'value' }] },
    { name: 'demo-state-read', repo: 'demo', policies: [{ scope: 'bucket', groups: ['Workers R2 Storage Bucket Item Read'] }], secrets: [{ env: 'tofu-plan', name: 'R2_ACCESS_KEY_ID', from: 'id' }, { env: 'tofu-plan', name: 'R2_SECRET_ACCESS_KEY', from: 'sha256' }] },
  ],
};
