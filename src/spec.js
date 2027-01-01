// Den faste lista over tokenene som fornyes (tokens.json). Lista bygges inn i Workeren ved publisering, så den kan
// bare endres av den som publiserer fra PC-en. Fornyeren lager aldri et token som ikke står her, med andre
// rettigheter enn her, eller med lengre levetid enn MAX_DAYS.

export const SCOPES = {
  account: 'com.cloudflare.api.account',
  zone: 'com.cloudflare.api.account.zone',
  bucket: 'com.cloudflare.edge.r2.bucket',
  // Bare de Workers som står i «workers» (Individual Workers-rettighetene), nestet under kontoen
  workers: 'com.cloudflare.edge.worker.script',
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
// Rettigheter som gjelder alle Workers, alle D1-databaser eller alle R2-bøtter i kontoen, eller innloggingen (IdP).
// Med dem kan et token endre det som ikke hører til det, også Konto («protected»), sikkerhetskopiene og hvem
// innloggingen sier at man er. Publisering bruker scope «workers» med egne Workers. D1, bøttene og IdP kan ikke snevres
// inn, så ingen token i lista får skrive der (R2-objekter i én bøtte går med scope bucket).
const BROAD = /^(workers scripts (write|edit)|workers (editor|admin)|d1 (write|edit)|workers r2 storage (write|edit)|access: identity providers (write|edit))$/i;
const SCRIPT = /^[a-z0-9][a-z0-9_-]{0,62}$/;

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
  const owners = new Map();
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
    if (t.renew_after != null && (typeof t.renew_after !== 'string' || !t.renew_test || t.renew_after === n)) err(`${n}: renew_after er navnet på et annet token og krever renew_test`);
    if (t.allow_rights_change != null && typeof t.allow_rights_change !== 'boolean' && (typeof t.allow_rights_change !== 'string' || !/^[a-z0-9-]{1,40}$/.test(t.allow_rights_change))) err(`${n}: allow_rights_change er true, false eller en kort tekst (a-z, 0-9, -)`);
    if (!Array.isArray(t.policies) || !t.policies.length) err(`${n}: policies mangler`);
    for (const p of t.policies || []) {
      if (!SCOPES[p?.scope]) err(`${n}: ukjent scope ${p?.scope}`);
      if (!Array.isArray(p?.groups) || !p.groups.length) err(`${n}: groups mangler`);
      for (const g of p?.groups || []) {
        if (typeof g !== 'string' || !g.trim()) err(`${n}: tom rettighet`);
        else if (FORBIDDEN.test(g)) err(`${n}: rettigheten «${g}» gis aldri videre`);
        else if (BROAD.test(g)) err(`${n}: «${g}» gjelder hele kontoen; bruk scope workers med egne Workers, eller D1 Read`);
      }
      if (p?.scope === 'workers') {
        if (!Array.isArray(p.workers) || !p.workers.length) err(`${n}: workers mangler`);
        for (const w of p.workers || []) {
          if (typeof w !== 'string' || !SCRIPT.test(w)) err(`${n}: ugyldig Worker ${JSON.stringify(w)}`);
          else if ((spec.protected || []).includes(w) && w !== t.owns) err(`${n}: ${w} er beskyttet og kan ikke stå i noen token`);
        }
      } else if (p?.workers != null) err(`${n}: workers hører bare til scope workers`);
    }
    // owns: publiseringstokenet til en beskyttet Worker selv. Det får bare den ene Workeren, og bare ett token kan eie den.
    if (t.owns != null) {
      const ws = (t.policies || []).filter((p) => p?.scope === 'workers').flatMap((p) => p.workers || []);
      if (!(spec.protected || []).includes(t.owns)) err(`${n}: owns må være en Worker i protected`);
      else if (ws.length !== 1 || ws[0] !== t.owns) err(`${n}: et token som eier ${t.owns}, får bare den Workeren`);
      else if (owners.has(t.owns)) err(`${n}: ${t.owns} eies alt av ${owners.get(t.owns)}`);
      else owners.set(t.owns, n);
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
    for (const c of t.deny || []) if (!PATH.test(c)) err(`${n}: ugyldig deny ${c}`);
    if (!bucket && !(t.check || []).length) err(`${n}: check mangler, så et token med feil rettigheter ville ikke bli oppdaget`);
  }
  if (typeof spec.self !== 'string' || !NAME.test(spec.self)) err('self mangler');
  for (const t of spec.tokens) {
    const a = t?.renew_after && spec.tokens.find((x) => x.name === t.renew_after);
    if (t?.renew_after && !a?.renew_test) err(`${t.name}: renew_after må vise til et token i lista med renew_test`);
  }
  if (names.has(lookupName(spec))) err(`${lookupName(spec)} er reservert for oppslaget av Workers`);
  if (spec.protected != null && (!Array.isArray(spec.protected) || spec.protected.some((w) => typeof w !== 'string' || !SCRIPT.test(w)))) err('protected er en liste med Workers');
  if (errors.length) throw new SpecError(errors.join('; '));
  return spec;
}

/** Det kortlivede tokenet som bare leser Workers-lista, så taggene til Workers i scope workers kan slås opp. */
export const lookupName = (spec) => `${spec.self}-lookup`;
/** Kallene som skal avvises for et token: deny fra lista, og for scope workers hver beskyttet Worker. */
export const denyOf = (spec, t) => [...new Set([
  ...(t.deny || []),
  ...(t.policies.some((p) => p.scope === 'workers') ? (spec.protected || []).filter((w) => w !== t.owns).map((w) => `/accounts/{account}/workers/scripts/${w}/settings`) : []),
])];
export const daysOf = (spec, t) => t.days ?? spec.defaults.days;
export const renewDaysOf = (spec, t) => t.renew_days ?? spec.defaults.renew_days;
export const repos = (spec) => [...new Set(spec.tokens.map((t) => t.repo))].sort();
