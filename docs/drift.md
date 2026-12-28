# Drift

## Stoppe fornyeren og trekke tilbake tilgangen

Gjør det første punktet for å stoppe alt med en gang. Resten rydder.

1. **Cloudflare, hovedkontoen** → Manage Account → Account API Tokens → slett **`token-rotator`**. Da kan fornyeren
   verken lage eller slette noe. Tokenene den har laget, virker til de går ut (høyst 60 dager).
2. **GitHub** → https://github.com/organizations/hofstadnet/settings/installations → HofstadNET Token Rotator →
   **Suspend** (eller Uninstall). Da kan den ikke skrive hemmeligheter.
3. **Workeren**: `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Mode off`, eller slett den i
   fornyerens konto med `npx.cmd wrangler delete`.

Etterpå fornyes tokenene for hånd som før (`setup.ps1 -ReplaceTokens` i hvert repo). Status varsler 21 dager før de
går ut.

## Slå på igjen

Lag et nytt oppstartstoken (oppsett punkt 3) og kjør `scripts\setup.ps1 -NewBootToken`. En ny appnøkkel:
`-NewAppKey`. Virker ikke fornyerens eget token i KV lenger (utløpt eller slettet), prøver fornyeren oppstartstokenet
neste natt. Har det bare «Account API Tokens Write», tas det i bruk og lagres i KV. Tilstanden for de andre tokenene
står, og rapporten sier at oppstartstokenet er tatt i bruk.

## Når du får e-post

| E-post | Hva du gjør |
|---|---|
| *Fornyingen av tokenene feilet* | Les feilen i e-posten eller i Status. Tokenene virker til de går ut, og fornyeren prøver hver natt. |
| *Fornyeren av tokenene har ikke kjørt* | Fornyerens konto → Workers → `hofstadnet-token-rotator` → Logs. Har eget token gått ut eller blitt slettet: `setup.ps1 -NewBootToken`. |
| *… utløper snart* (fra Avhengigheter) | Fornyeren har ikke klart å fornye i tide. Se de to over, eller forny for hånd med `setup.ps1 -ReplaceTokens` i repoet. |

Vanlige feil:

- *rettigheten «…» finnes ikke i Cloudflare*: navnet i `tokens.json` er feil eller endret hos Cloudflare.
- *rettighetene i lista er ulike dem tokenet har i dag*: tokenet er endret for hånd, eller lista er feil. Meldes hver
  natt til det er rettet, også om det er lenge til fornyingen. Rapporten sier hvilke rettigheter tokenet har i dag som
  ikke står i lista, og omvendt (bare navnene), så lista kan rettes uten å åpne dashbordet.
- *får ikke svar på …*: det nye tokenet har ikke rettighetene jobben trenger. Det nye er slettet, det gamle virker.
- *GitHub … 403/404*: appen mangler på repoet, eller miljøet finnes ikke.
- *det gamle tokenet er fortsatt i bruk etter overlappen*: noe bruker fortsatt den gamle verdien (`last_used_on` hos
  Cloudflare de siste to dagene), for eksempel en Worker som får hemmeligheten først når den publiseres. Det gamle slettes
  ikke før det er ubrukt i to dager. Publiser repoet som står i meldingen (Run workflow), så tar det det nye i bruk.
  Det gamle virker til det går ut, rundt tre uker etter fornyingen.

## Legge til eller endre et token

1. Legg det i `tokens.json` med navn, repo, rettigheter, `check` og hemmelighetene (samme form som `infra/tokens.json`
   i wx).
2. `npm run test:unit` og `npm run check`, pull request.
3. Når den er slått sammen: `scripts\setup.ps1` fra PC-en. Lista er bygd inn i Workeren, så den endres bare ved
   publisering.
4. Er repoet nytt: legg det til i installasjonen av GitHub-appen.

## Prøve fornyingen

Sett `"renew_test": "<kort navn>"` på et token i `tokens.json` og publiser. Neste natt fornyes det én gang, uansett
hvor lenge det er igjen, og navnet lagres i tilstanden, så det skjer ikke igjen før du setter et nytt navn. Det gamle
slettes etter overlappen som vanlig. Kjør så jobben som bruker tokenet, og se at den blir grønn.
