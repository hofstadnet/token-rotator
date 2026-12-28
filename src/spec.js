// Den faste lista over tokenene som fornyes (tokens.json). Lista bygges inn i Workeren ved publisering, så den kan
// bare endres av den som publiserer fra PC-en. Fornyeren lager aldri et token som ikke står her, med andre
// rettigheter enn her, eller med lengre levetid enn MAX_DAYS.

export const SCOPES = {
  account: 'com.cloudflare.api.account',
  zone: 'com.cloudflare.api.account.zone',
  bucket: 'com.cloudflare.edge.r2.bucket',
};
export const FROM = ['value', 'id', 'sha256'];
export const MAX_DAYS = 90;
const NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
const SECRET = /^[A-Z][A-Z0-9_]{1,63}$/;
const ENV = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REPO = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const PATH = /^\/(accounts\/\{account\}|zones\/\{zone\})\/[a-z0-9_/-]{1,120}$/;
// Rettigheter fornyeren aldri gir videre: de som lager token, endrer medlemmer eller rører fakturering.
const FORBIDDEN = /api tokens|member|billing|account settings write|user details/i;

export class SpecError extends Error {}

/** Kontrollerer lista. Kaster SpecError med alle feilene samlet. Gir lista som den er. */
export function validateSpec(spec) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.tokens)) throw new SpecError('tokens mangler');
  const d = spec.defaults || {};
  if (!Number.isInteger(d.days) || d.days < 7 || d.days > MAX_DAYS) err(`defaults.days må være 7–${MAX_DAYS}`);
  if (!Number.isInteger(d.renew_days) || d.renew_days < 3 || d.renew_days >= d.days) err('defaults.renew_days må være mindre enn days');
  if (!Number.isInteger(d.overlap_days) || d.overlap_days < 1 || d.overlap_days > 14) err('defaults.overlap_days må være 1–14');
  if (d.renew_days - d.overlap_days < 7) err('renew_days minus overlap_days må gi minst 7 dager til å rette en feil');
  if (typeof spec.zone !== 'string' || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(spec.zone)) err('zone mangler');
  if (typeof spec.bucket !== 'string' || !/^[a-z0-9-]{3,63}$/.test(spec.bucket)) err('bucket mangler');
  const names = new Set();
  const targets = new Set();
  for (const t of spec.tokens) {
    const n = t?.name;
    if (typeof n !== 'string' || !NAME.test(n)) { err(`ugyldig navn ${JSON.stringify(n)}`); continue; }
    if (names.has(n)) err(`${n}: står to ganger`);
    names.add(n);
    if (n === spec.self) err(`${n}: fornyerens eget token kan ikke stå i lista`);
    if (typeof t.repo !== 'string' || !REPO.test(t.repo)) err(`${n}: repo mangler`);
    if (t.days != null && (!Number.isInteger(t.days) || t.days < 7 || t.days > MAX_DAYS)) err(`${n}: days må være 7–${MAX_DAYS}`);
    if (t.renew_days != null && (!Number.isInteger(t.renew_days) || t.renew_days >= (t.days ?? d.days))) err(`${n}: renew_days må være mindre enn days`);
    if (t.renew_test != null && (typeof t.renew_test !== 'string' || !/^[a-z0-9-]{1,40}$/.test(t.renew_test))) err(`${n}: renew_test er en kort tekst (a-z, 0-9, -)`);
    if (t.allow_rights_change != null && typeof t.allow_rights_change !== 'boolean') err(`${n}: allow_rights_change er true eller false`);
    if (!Array.isArray(t.policies) || !t.policies.length) err(`${n}: policies mangler`);
    for (const p of t.policies || []) {
      if (!SCOPES[p?.scope]) err(`${n}: ukjent scope ${p?.scope}`);
      if (!Array.isArray(p?.groups) || !p.groups.length) err(`${n}: groups mangler`);
      for (const g of p?.groups || []) {
        if (typeof g !== 'string' || !g.trim()) err(`${n}: tom rettighet`);
        else if (FORBIDDEN.test(g)) err(`${n}: rettigheten «${g}» gis aldri videre`);
      }
    }
    if (!Array.isArray(t.secrets) || !t.secrets.length) err(`${n}: secrets mangler`);
    for (const s of t.secrets || []) {
      if (!ENV.test(s?.env || '')) err(`${n}: ugyldig miljø`);
      if (!SECRET.test(s?.name || '')) err(`${n}: ugyldig navn på hemmelighet`);
      if (!FROM.includes(s?.from)) err(`${n}: from må være ${FROM.join(', ')}`);
      const key = `${t.repo}/${s?.env}/${s?.name}`;
      if (targets.has(key)) err(`${n}: ${key} skrives av to tokens`);
      targets.add(key);
    }
    const bucket = (t.policies || []).some((p) => p?.scope === 'bucket');
    if (bucket && (t.secrets || []).some((s) => s?.from === 'value')) err(`${n}: R2-nøkler bruker id og sha256, ikke value`);
    for (const c of t.check || []) if (!PATH.test(c)) err(`${n}: ugyldig check ${c}`);
    if (!bucket && !(t.check || []).length) err(`${n}: check mangler, så et token med feil rettigheter ville ikke bli oppdaget`);
  }
  if (typeof spec.self !== 'string' || !NAME.test(spec.self)) err('self mangler');
  if (errors.length) throw new SpecError(errors.join('; '));
  return spec;
}

export const daysOf = (spec, t) => t.days ?? spec.defaults.days;
export const renewDaysOf = (spec, t) => t.renew_days ?? spec.defaults.renew_days;
export const repos = (spec) => [...new Set(spec.tokens.map((t) => t.repo))].sort();
