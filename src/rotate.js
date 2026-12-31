// Selve fornyingen, som sertifikater med ACME: kort levetid, fornying i god tid, overlapp mellom gammelt og nytt,
// kontroll før det gamle slettes, og varsel bare når noe feiler.
//
// For hvert token i den faste lista (tokens.json):
//   1. Er det mindre enn renew_days igjen (eller finnes ikke tokenet), lages et nytt med rettighetene fra lista.
//   2. Det nye tokenet må få svar på kallene i «check», ellers slettes det, og det gamle står urørt.
//   3. Verdien legges i hemmelighetene i GitHub-miljøene. Verdien finnes bare i minnet under kjøringen.
//   4. Først når alle hemmelighetene er skrevet, settes de gamle tokenene med samme navn til sletting etter
//      overlap_days. Jobber som alt har startet med det gamle, får kjøre ferdig.
// Feiler steg 3 halvveis, beholdes både det nye og det gamle, og neste kjøring lager et nytt og skriver alt på nytt.
//
// Fornyerens eget token har bare «Account API Tokens Write». Det sjekkes ved hver kjøring: har det flere rettigheter,
// stopper fornyeren. Det byttes når det er SELF_RENEW_DAYS igjen.

import { cf as cfClient, sha256hex } from './cf.js';
import { SCOPES, daysOf, denyOf, lookupName, renewDaysOf } from './spec.js';
import { clearJournal, loadJournal, loadSelf, loadState, saveJournal, saveSelf, saveState } from './state.js';

export const DAY = 864e5;
export const SELF_DAYS = 90;
export const SELF_RENEW_DAYS = 60;
export const SELF_GROUP = /^Account API Tokens (Write|Edit)$/;
/** Et gammelt token som er brukt så nylig (last_used_on), regnes som i bruk og slettes ikke etter overlappen. */
export const IN_USE_DAYS = 2;
const MAX_RUNS = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const date = (s) => (s ? String(s).slice(0, 10) : null);

/** Bygger policyene for Cloudflare fra lista: rettighetene slås opp etter navn og ressurstype. */
const policyIds = (ps) => [...new Set((ps || []).flatMap((p) => (p.permission_groups || []).map((g) => g.id)))].sort().join(',');

/**
 * Hele policyen i en form som kan sammenlignes: virkning, rettigheter og ressurser. Taggen til en Worker byttes med *,
 * fordi lista bare har navnet og nattesjekken ikke slår opp taggene (det koster kall). Antallet Workers telles likevel.
 */
const canon = (r) => (r && typeof r === 'object'
  ? Object.entries(r).map(([k, v]) => [k.startsWith(`${SCOPES.workers}.`) ? `${SCOPES.workers}.*` : k, canon(v)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  : r);
export const policyShape = (ps) => (ps || []).map((p) => JSON.stringify([
  p.effect || 'allow',
  [...new Set((p.permission_groups || []).map((g) => g.id))].sort(),
  canon(p.resources || {}),
])).sort().join('|');

/**
 * Unntaket for nye rettigheter (allow_rights_change). Det gjelder til tokenet er fornyet én gang med det, og slutter så
 * av seg selv, selv om det står igjen i lista. Med renew_test er unntaket brukt når prøven er gjort. Uten renew_test
 * lagres navnet på unntaket (true eller en kort tekst) i tilstanden når tokenet er fornyet. Et nytt unntak senere
 * trenger et nytt navn (eller en ny renew_test). Gir navnet når unntaket gjelder, ellers null.
 */
export function rightsException(t, st) {
  if (!t.allow_rights_change) return null;
  if (t.renew_test) return st?.renew_test === t.renew_test ? null : `test:${t.renew_test}`;
  const label = String(t.allow_rights_change);
  return st?.rights_change === label ? null : label;
}

/**
 * tags: navn på Worker -> tag (Cloudflare bruker taggen i ressursen). Uten tags (bare for å sammenligne rettighetene)
 * brukes navnet, for sammenligningen ser bare på rettighetene.
 */
export function buildPolicies(t, { groups, account, zoneId, bucket, tags }) {
  const resources = {
    account: () => ({ [`com.cloudflare.api.account.${account}`]: '*' }),
    zone: () => ({ [`com.cloudflare.api.account.zone.${zoneId}`]: '*' }),
    bucket: () => ({ [`com.cloudflare.edge.r2.bucket.${account}_default_${bucket}`]: '*' }),
    // Nestet under kontoen, med taggen til hver Worker. Finnes ikke Workeren, lages ikke tokenet.
    workers: (p) => ({ [`com.cloudflare.api.account.${account}`]: Object.fromEntries(p.workers.map((w) => {
      const tag = tags ? tags.get(w) : w;
      if (!tag) throw new Error(`fant ikke Workeren ${w} i kontoen`);
      return [`${SCOPES.workers}.${tag}`, '*'];
    })) }),
  };
  return t.policies.map((p) => ({
    effect: 'allow',
    resources: resources[p.scope](p),
    permission_groups: p.groups.map((name) => {
      const g = groupFor(groups, name, p.scope);
      if (!g) throw new Error(`rettigheten «${name}» for ${p.scope} finnes ikke i Cloudflare`);
      return { id: g.id };
    }),
  }));
}

/** Rettigheten med navnet og ressurstypen. For scope workers godtas også navnet alene, når det bare finnes én. */
function groupFor(groups, name, scope) {
  const exact = groups.find((x) => x.name === name && (x.scopes || []).includes(SCOPES[scope]));
  if (exact || scope !== 'workers') return exact;
  const byName = groups.filter((x) => x.name === name);
  return byName.length === 1 ? byName[0] : null;
}

function afterOk(spec, t, state, now) {
  if (!t.renew_after) return true;
  const a = spec.tokens.find((x) => x.name === t.renew_after);
  const sa = state.tokens[t.renew_after];
  const at = Date.parse(sa?.current?.renewed || '');
  return Boolean(a?.renew_test && sa?.renew_test === a.renew_test && Number.isFinite(at) && now - at >= 20 * 3600e3);
}

const needsTags = (t) => t.policies.some((p) => p.scope === 'workers');

/**
 * Slår opp taggene til Workers i kontoen. Fornyerens eget token kan bare lage tokens, så den lager et token som bare
 * kan lese Workers-lista, i høyst en time, og sletter det med en gang etterpå.
 */
export async function lookupTags(spec, { api, groups, account, fetch, wait, tries, now }) {
  const read = groups.find((x) => x.name === 'Workers Scripts Read' && (x.scopes || []).includes(SCOPES.account));
  if (!read) throw new Error('rettigheten «Workers Scripts Read» finnes ikke i Cloudflare');
  const made = (await api.call('POST', `/accounts/${account}/tokens`, {
    name: lookupName(spec),
    policies: [{ effect: 'allow', resources: { [`com.cloudflare.api.account.${account}`]: '*' }, permission_groups: [{ id: read.id }] }],
    expires_on: iso(now + 3600e3),
  })).result;
  try {
    const c = cfClient(made.value, { fetch });
    for (let i = 1; ; i++) {
      try {
        const list = await c.all(`/accounts/${account}/workers/scripts`);
        return new Map(list.filter((w) => w.id && w.tag).map((w) => [w.id, w.tag]));
      } catch (e) { if (i >= tries) throw new Error(`fikk ikke lest Workers-lista (${e.status || 'feil'})`); await wait(); }
    }
  } finally {
    made.value = null;
    try { await api.call('DELETE', `/accounts/${account}/tokens/${made.id}`); } catch { /* går ut av seg selv innen en time */ }
  }
}

/** Prøver kallene i check med det nye tokenet. Nye tokens kan bruke litt tid før de virker overalt. */
export async function checkToken(spec, t, value, { account, zoneId, fetch, wait, tries }) {
  const c = cfClient(value, { fetch });
  const fill = (path) => path.replace('{account}', account).replace('{zone}', zoneId);
  for (const path of t.check || []) {
    for (let i = 1; ; i++) {
      try { await c.get(fill(path)); break; } catch (e) { if (i >= tries) throw new Error(`${t.name} får ikke svar på ${path} (${e.status || 'feil'})`); await wait(); }
    }
  }
  // Det nye tokenet skal ikke nå det som er beskyttet. Svarer det på noe her, er rettighetene for vide, og det brukes ikke.
  for (const path of denyOf(spec, t)) {
    let status = 0;
    try { await c.get(fill(path)); status = 200; } catch (e) { status = e.status || 0; }
    if (![401, 403, 404].includes(status)) throw new Error(`${t.name} når ${path} (${status || 'feil'}), som skal være stengt`);
  }
}

export async function secretValue(from, made) {
  if (from === 'value') return made.value;
  if (from === 'id') return made.id;
  return sha256hex(made.value);
}

/**
 * Én kjøring. deps: kv, gh (fra gh.js, ikke innlogget), fetch, now, log, wait. env: BOOT_TOKEN, STATE_KEY,
 * ACCOUNT_ID, ZONE_ID, MODE (on, plan eller off). Gir rapporten til Status, uten verdier og id-er.
 */
export async function run(spec, env, deps) {
  const now = deps.now ?? Date.now();
  const log = deps.log ?? (() => {});
  const wait = deps.wait ?? (() => sleep(5000));
  const tries = deps.tries ?? 12;
  const mode = ['on', 'plan', 'off'].includes(env.MODE) ? env.MODE : 'plan';
  const report = { schema: 'hofstadnet-rotation/1', at: iso(now), mode, ok: true, self: null, tokens: [], problems: [] };
  const fail = (msg) => { report.ok = false; report.problems.push(String(msg).slice(0, 200)); log('rotation.failed', { problem: String(msg).slice(0, 200) }); };
  if (mode === 'off') { report.problems.push('fornyeren er slått av (MODE=off)'); return report; }
  // Workers Free tillater 50 kall ut per kjøring. deps.budget teller dem (index.js). Det som ikke rekker i natt, tas
  // neste natt, og det holdes igjen nok til å slette, bytte eget token og sende rapporten.
  const RESERVE = 8;
  const enough = (n) => !deps.budget || deps.budget.left >= n + RESERVE;
  let ghReady = false;

  const account = env.ACCOUNT_ID;
  const zoneId = env.ZONE_ID;
  const state = await loadState(deps.kv);

  // Fornyerens eget token: det siste den laget selv (KV), ellers oppstartstokenet. Virker ikke det i KV (utløpt eller
  // slettet), prøves oppstartstokenet, så et nytt BOOT_TOKEN fra setup.ps1 tar over. Det tas bare i bruk når det er
  // verifisert og bare har «Account API Tokens Write», og lagres da i KV. Tilstanden for de andre tokenene står urørt.
  let stored = null;
  try { stored = await loadSelf(deps.kv, env.STATE_KEY); } catch { fail('kunne ikke lese fornyerens eget token i KV'); return report; }
  const candidates = [...new Set([stored, env.BOOT_TOKEN].filter(Boolean))];
  if (!candidates.length) { fail('mangler fornyerens token (BOOT_TOKEN)'); return report; }

  let api, self, groups, all, selfValue;
  let lastError = null;
  for (const value of candidates) {
    const c = cfClient(value, { fetch: deps.fetch });
    try {
      const v = (await c.get(`/accounts/${account}/tokens/verify`)).result;
      const me = (await c.get(`/accounts/${account}/tokens/${v.id}`)).result;
      const gs = (await c.get(`/accounts/${account}/tokens/permission_groups`)).result || [];
      const nameOf = (g) => g.name || gs.find((x) => x.id === g.id)?.name || '';
      const extra = (me.policies || []).flatMap((p) => p.permission_groups || []).filter((g) => !SELF_GROUP.test(nameOf(g)));
      if (extra.length || !(me.policies || []).length) { lastError = 'rights'; continue; }
      all = await c.all(`/accounts/${account}/tokens`);
      [api, self, groups, selfValue] = [c, me, gs, value];
      break;
    } catch (e) { lastError = e; }
  }
  if (!api) {
    if (lastError === 'rights') fail('fornyerens token har flere rettigheter enn «Account API Tokens Write», så fornyeren stopper');
    else fail(`kunne ikke lese tokenene i Cloudflare: ${lastError?.message || 'ukjent feil'}`);
    return report;
  }
  if (stored && selfValue !== stored) {
    // Tokenet i KV virket ikke. Oppstartstokenet tar over, også neste natt
    report.problems.push('fornyerens token i KV virket ikke, så oppstartstokenet (BOOT_TOKEN) er tatt i bruk');
    log('rotation.self_from_boot', {});
    if (mode === 'on') { try { await saveSelf(deps.kv, env.STATE_KEY, selfValue); } catch { fail('kunne ikke lagre oppstartstokenet i KV'); } }
  }
  report.self = { expires: date(self.expires_on) };
  let tags = null;
  // Et oppslagstoken som ble stående fra en kjøring som stoppet, slettes (det går uansett ut etter en time)
  if (mode === 'on') for (const x of all.filter((y) => y.name === lookupName(spec))) { try { await api.call('DELETE', `/accounts/${account}/tokens/${x.id}`); } catch { /* går ut av seg selv */ } }

  const journaled = [];
  for (const t of spec.tokens) {
    let st = state.tokens[t.name] || { pending: [] };
    // Stoppet forrige kjøring midt i en fornying? Da finnes et nytt token som tilstanden ikke kjenner, og det er ukjent
    // hvor mange hemmeligheter som fikk det. Begge beholdes, og tokenet fornyes på nytt, så alle får samme verdi og de
    // andre slettes etter overlappen.
    const j = await loadJournal(deps.kv, t.name);
    if (j?.id) {
      journaled.push(t.name);
      if (j.id !== st.current?.id && all.some((x) => x.id === j.id && x.name === t.name)) {
        st = { ...st, retry: true };
        state.tokens[t.name] = st;
        fail(`${t.name}: forrige kjøring stoppet midt i fornyingen, så det fornyes på nytt`);
      }
    }
    const same = all.filter((x) => x.name === t.name);
    const current = same.find((x) => x.id === st.current?.id) || same.slice().sort((a, b) => Date.parse(b.issued_on || 0) - Date.parse(a.issued_on || 0))[0];
    const exp = current?.expires_on ? Date.parse(current.expires_on) : NaN;
    const left = Number.isFinite(exp) ? Math.floor((exp - now) / DAY) : null;
    // renew_test: fornyes én gang med en gang, som en prøve. Verdien lagres når det er gjort, så det skjer ikke igjen.
    // renew_after: prøven venter til et annet token har hatt sin prøve for minst ett døgn siden, så én publisering kan
    // ta én side først og resten natten etter, når den første er sjekket.
    const test = t.renew_test && st.renew_test !== t.renew_test && afterOk(spec, t, state, now);
    const need = !current || left == null || left < renewDaysOf(spec, t) || st.retry || test;
    const row = { name: t.name, repo: t.repo, expires: date(current?.expires_on), days_left: left, result: need ? 'due' : 'ok' };
    report.tokens.push(row);
    const exception = rightsException(t, st);
    // Står unntaket igjen etter at det er brukt, gjelder det ikke lenger. Det sies fra om, så det fjernes fra lista.
    if (t.allow_rights_change && !exception) report.problems.push(`${t.name}: allow_rights_change er brukt og gjelder ikke lenger, så det kan fjernes fra tokens.json`);
    // Rettighetene sjekkes hver natt, ikke bare når tokenet skal fornyes, så en feil i lista meldes måneder før
    if (!need && current && !exception) {
      try {
        const want = buildPolicies(t, { groups, account, zoneId, bucket: spec.bucket });
        // Samme rettigheter, men andre ressurser eller virkning (for eksempel hele kontoen i stedet for én Worker):
        // meldes, men stopper ikke fornyingen, fordi det nye tokenet uansett lages fra lista
        if (policyIds(current.policies) === policyIds(want) && policyShape(current.policies) !== policyShape(want)) {
          fail(`${t.name}: tokenet gjelder i dag andre ressurser enn lista (konto, sone, bøtte eller Workers). Fornyingen lager det fra lista`);
        }
        if (policyIds(current.policies) !== policyIds(want)) {
          fail(`${t.name}: rettighetene i lista er ulike dem tokenet har i dag, og det blir ikke fornyet før lista er rettet`);
          // Bare navnene på rettighetene, så lista kan rettes uten å se på tokenet i dashbordet
          const nameOf = (g) => g.name || groups.find((x) => x.id === g.id)?.name || 'ukjent rettighet';
          const names = (ps) => new Map((ps || []).flatMap((x) => x.permission_groups || []).map((g) => [g.id, nameOf(g)]));
          const have = names(current.policies);
          const listed = names(want);
          const onlyHave = [...have].filter(([id]) => !listed.has(id)).map(([, n]) => n);
          const onlyList = [...listed].filter(([id]) => !have.has(id)).map(([, n]) => n);
          if (onlyHave.length) fail(`${t.name} har i dag, men ikke i lista: ${onlyHave.join(', ')}`);
          if (onlyList.length) fail(`${t.name} har i lista, men ikke i dag: ${onlyList.join(', ')}`);
        }
      } catch (e) { fail(`${t.name}: ${e.message}`); }
    }
    if (!need || mode === 'plan') { if (need) row.result = 'planned'; state.tokens[t.name] = st; continue; }

    const cost = 1 + (t.check?.length || 1) * 3 + t.secrets.length * 2 + (ghReady ? 0 : 2) + (needsTags(t) && !tags ? 5 : 0) + 1;
    if (!enough(cost)) { log('rotation.deferred', { token: t.name }); state.tokens[t.name] = st; continue; }
    ghReady = true;
    let made = null;
    let written = 0;
    try {
      if (needsTags(t) && !tags) tags = await lookupTags(spec, { api, groups, account, fetch: deps.fetch, wait, tries, now });
      const policies = buildPolicies(t, { groups, account, zoneId, bucket: spec.bucket, tags });
      // Har tokenet i dag andre rettigheter enn lista, fornyes det ikke: da er lista feil, eller noen har endret
      // tokenet for hånd. allow_rights_change i lista godtar endringen én gang, med vilje (rightsException).
      if (current && !exception) {
        if (policyIds(current.policies) !== policyIds(policies)) throw new Error('rettighetene i lista er ulike dem tokenet har i dag, så det fornyes ikke (rett tokens.json, eller sett allow_rights_change)');
      }
      const expiresOn = iso(now + daysOf(spec, t) * DAY);
      made = (await api.call('POST', `/accounts/${account}/tokens`, { name: t.name, policies, expires_on: expiresOn })).result;
      await saveJournal(deps.kv, t.name, { id: made.id, at: iso(now) });
      if (!journaled.includes(t.name)) journaled.push(t.name);
      await checkToken(spec, t, made.value, { account, zoneId, fetch: deps.fetch, wait, tries });
      for (const s of t.secrets) {
        await deps.gh.setEnvSecret(t.repo, s.env, s.name, await secretValue(s.from, made));
        written++;
      }
      // Alt er skrevet: de andre med samme navn slettes etter overlappen
      const deleteAfter = iso(now + spec.defaults.overlap_days * DAY);
      const pending = new Map((st.pending || []).map((p) => [p.id, p]));
      // since: når tokenet ble erstattet. Brukes det etter det, har noe ikke tatt i bruk det nye (sjekken under). Hver
      // generasjon har sitt eget tidspunkt, så to fornyinger på rad sammenligner ikke med feil generasjon.
      for (const x of all.filter((y) => y.name === t.name && y.id !== made.id)) if (!pending.has(x.id)) pending.set(x.id, { id: x.id, delete_after: deleteAfter, since: iso(now) });
      // rights_change: unntaket er brukt. Det forrige navnet beholdes når tokenet fornyes uten unntak, så et unntak som
      // står igjen i lista, ikke gjelder på nytt.
      const used = exception && !t.renew_test ? String(t.allow_rights_change) : st.rights_change;
      state.tokens[t.name] = { current: { id: made.id, expires: expiresOn, renewed: iso(now) }, pending: [...pending.values()], ...(t.renew_test ? { renew_test: t.renew_test } : {}), ...(used ? { rights_change: used } : {}) };
      Object.assign(row, { expires: date(expiresOn), days_left: daysOf(spec, t), result: 'renewed' });
      log('rotation.renewed', { token: t.name });
    } catch (e) {
      row.result = 'failed';
      fail(`${t.name}: ${e.message}`);
      if (made && written === 0) {
        try { await api.call('DELETE', `/accounts/${account}/tokens/${made.id}`); } catch { fail(`${t.name}: det nye tokenet kunne ikke slettes igjen`); }
        state.tokens[t.name] = st;
      } else if (made) {
        // Noen hemmeligheter har fått det nye: behold begge, og lag et nytt neste gang
        state.tokens[t.name] = { ...st, retry: true };
      }
    } finally {
      if (made) made.value = null;
    }
  }

  // Slett gamle tokens når overlappen er over. Bare id-er fornyeren har satt til sletting, og bare med riktig navn.
  if (mode === 'on') {
    for (const t of spec.tokens) {
      const st = state.tokens[t.name];
      if (!st?.pending?.length) continue;
      const keep = [];
      for (const p of st.pending) {
        const tok = all.find((x) => x.id === p.id);
        if (!tok) continue;
        if (tok.name !== t.name || Date.parse(p.delete_after) > now) { keep.push(p); continue; }
        // Brukes det gamle fortsatt etter overlappen, har ikke alle tatt i bruk det nye (for eksempel en Worker som får
        // verdien først ved neste publisering). Da slettes det ikke, og rapporten sier fra mens det gamle ennå virker.
        const used = Date.parse(tok.last_used_on || '');
        if (Number.isFinite(used) && used > now - IN_USE_DAYS * DAY && used > Date.parse(p.since || st.current?.renewed || 0)) {
          keep.push(p);
          fail(`${t.name}: det gamle tokenet er fortsatt i bruk etter overlappen, så det slettes ikke. Publiser ${t.repo} på nytt, så det nye tas i bruk`);
          continue;
        }
        if (!enough(1)) { keep.push(p); continue; }
        try { await api.call('DELETE', `/accounts/${account}/tokens/${p.id}`); log('rotation.deleted', { token: t.name }); } catch (e) { keep.push(p); fail(`${t.name}: kunne ikke slette det gamle (${e.status || 'feil'})`); }
      }
      st.pending = keep;
    }
  }

  // Bytt fornyerens eget token i god tid. Det nye prøves før det lagres, og det gamle slettes først etterpå.
  const selfLeft = self.expires_on ? (Date.parse(self.expires_on) - now) / DAY : 0;
  if (mode === 'on' && selfLeft < SELF_RENEW_DAYS) {
    let made = null;
    try {
      const policies = self.policies.map((p) => ({ effect: p.effect || 'allow', resources: p.resources, permission_groups: p.permission_groups.map((g) => ({ id: g.id })) }));
      made = (await api.call('POST', `/accounts/${account}/tokens`, { name: spec.self, policies, expires_on: iso(now + SELF_DAYS * DAY) })).result;
      const next = cfClient(made.value, { fetch: deps.fetch });
      for (let i = 1; ; i++) { try { await next.get(`/accounts/${account}/tokens/verify`); break; } catch (e) { if (i >= tries) throw e; await wait(); } }
      await saveSelf(deps.kv, env.STATE_KEY, made.value);
      try { await next.call('DELETE', `/accounts/${account}/tokens/${self.id}`); } catch { fail('fornyerens gamle token kunne ikke slettes'); }
      report.self = { expires: date(iso(now + SELF_DAYS * DAY)), renewed: true };
      log('rotation.self_renewed', {});
    } catch (e) {
      fail(`fornyerens eget token: ${e.message}`);
      if (made) { try { await api.call('DELETE', `/accounts/${account}/tokens/${made.id}`); } catch { /* går ut av seg selv */ } }
    } finally { if (made) made.value = null; }
  }

  state.runs = [{ at: report.at, ok: report.ok, renewed: report.tokens.filter((r) => r.result === 'renewed').map((r) => r.name), failed: report.tokens.filter((r) => r.result === 'failed').map((r) => r.name) }, ...state.runs].slice(0, MAX_RUNS);
  await saveState(deps.kv, state);
  // Journalen fjernes først når tilstanden er lagret
  for (const name of journaled) { try { await clearJournal(deps.kv, name); } catch { /* prøves igjen neste natt */ } }
  return report;
}
