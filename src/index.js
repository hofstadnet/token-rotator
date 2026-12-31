// Fornyeren: en Worker uten adresse i en egen Cloudflare-konto. Den kjører bare etter planen (cron), hver natt, og
// svarer 404 på alt annet. Se README.md og docs/oppsett.md.
//
// Hemmeligheter (settes med wrangler secret put fra PC-en, aldri i GitHub):
//   BOOT_TOKEN   oppstartstokenet i hovedkontoen, bare «Account API Tokens Write». Byttes av fornyeren etter første
//                måned, og da er verdien her død.
//   STATE_KEY    32 tilfeldige byte i base64, krypterer fornyerens eget token i KV
//   GH_APP_ID, GH_APP_KEY   GitHub-appen som bare kan skrive hemmeligheter i miljøene
//   REPORT_KEY   delt med Status, signerer rapporten
//   ACCOUNT_ID, ZONE_ID     hovedkontoen og sonen (hemmeligheter bare for å holde repoet nøytralt)
// Logger har bare hendelse, tokennavn og antall, aldri verdier.

import spec from '../tokens.json';
import { validateSpec, repos } from './spec.js';
import { run } from './rotate.js';
import { gh } from './gh.js';
import { sendReport } from './report.js';

const log = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));

export async function rotateOnce(env, deps = {}) {
  validateSpec(spec);
  // Teller kallene ut, så fornyeren holder seg under grensen i Workers Free (50 per kjøring) og alltid får sendt rapporten
  const budget = { left: Number(env.MAX_SUBREQUESTS) || 50 };
  const base = deps.fetch || ((...a) => fetch(...a));
  const counted = (...a) => { budget.left--; return base(...a); };
  const client = gh({ appId: env.GH_APP_ID, key: env.GH_APP_KEY, org: env.GITHUB_ORG, repos: repos(spec), fetch: counted });
  const report = await run(spec, env, { kv: env.STATE, gh: client, log, ...deps, fetch: counted, budget });
  log('rotation.done', { ok: report.ok, mode: report.mode, renewed: report.tokens.filter((t) => t.result === 'renewed').length, failed: report.problems.length });
  if (env.STATUS_URL && env.REPORT_KEY) {
    try { await sendReport(report, { url: env.STATUS_URL, key: env.REPORT_KEY, fetch: counted }); }
    catch (e) { log('rotation.report_failed', { problem: e.message }); }
  }
  return report;
}

export default {
  async fetch() { return new Response('Not found', { status: 404 }); },
  async scheduled(_event, env, ctx) { ctx.waitUntil(rotateOnce(env)); },
};
