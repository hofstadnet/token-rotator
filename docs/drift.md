# Drift

## Stoppe fornyeren og trekke tilbake tilgangen

Gjør det første punktet for å stoppe alt med en gang. Resten rydder.

1. **Cloudflare, hovedkontoen** → Manage Account → Account API Tokens → slett **`token-rotator`**. Da kan fornyeren
   verken lage eller slette noe. Tokenene den har laget, virker til de går ut (høyst 60 dager).
2. **GitHub** → https://github.com/organizations/hofstadnet/settings/installations → HofstadNET Token Rotator →
   **Suspend** (eller Uninstall). Da kan den ikke skrive hemmeligheter.
3. **Workeren**: `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Mode off`, eller slett den i
   fornyerens konto med `npx.cmd wrangler delete`.

Etterpå fornyes tokenene for hånd fra samme liste, med `scripts/tokens.mjs` her (se *Tokens for hånd* under). Status
varsler 21 dager før de går ut.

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
| *… utløper snart* (fra Avhengigheter) | Fornyeren har ikke klart å fornye i tide. Se de to over, eller forny for hånd med `scripts/tokens.mjs` (*Tokens for hånd*). |

Vanlige feil:

- *rettigheten «…» finnes ikke i Cloudflare*: navnet i `tokens.json` er feil eller endret hos Cloudflare.
- *rettighetene i lista er ulike dem tokenet har i dag*: tokenet er endret for hånd, eller lista er feil. Meldes hver
  natt til det er rettet, også om det er lenge til fornyingen. Rapporten sier hvilke rettigheter tokenet har i dag som
  ikke står i lista, og omvendt (bare navnene), så lista kan rettes uten å åpne dashbordet.
- *tokenet gjelder i dag andre ressurser enn lista*: rettighetene er de samme, men for andre ressurser (for eksempel
  hele kontoen i stedet for én Worker eller sonen). Meldes hver natt, men stopper ikke fornyingen, som lager tokenet fra
  lista. Er det ikke ventet, sjekk revisjonsloggen i Cloudflare.
- *allow_rights_change er brukt og gjelder ikke lenger*: unntaket er brukt, fjern det fra `tokens.json` ved neste pull
  request (se under).
- *får ikke svar på …*: det nye tokenet har ikke rettighetene jobben trenger. Det nye er slettet, det gamle virker.
- *GitHub … 403/404*: appen mangler på repoet, eller miljøet finnes ikke.
- *det gamle tokenet er fortsatt i bruk etter overlappen*: noe bruker fortsatt den gamle verdien (`last_used_on` hos
  Cloudflare de siste to dagene), for eksempel en Worker som får hemmeligheten først når den publiseres. Det gamle slettes
  ikke før det er ubrukt i to dager. Publiser repoet som står i meldingen (Run workflow), så tar det det nye i bruk.
  Det gamle virker til det går ut, rundt tre uker etter fornyingen.

## Legge til eller endre et token

1. Legg det i `tokens.json` med navn, repo, rettigheter, `check` og hemmelighetene. Dette er den eneste lista over
   tokenene: repoene har ingen egen.
2. `npm run test:unit` og `npm run check`, pull request.
3. Når den er slått sammen: `scripts\setup.ps1` fra PC-en. Lista er bygd inn i Workeren, så den endres bare ved
   publisering.
4. Er repoet nytt: legg det til i installasjonen av GitHub-appen.

### Rettigheter per Worker

Publiseringstokenene har scope `workers`: rettigheten *Individual Workers Editor* bare for Workers som står i
`workers`, ikke for hele kontoen. Cloudflare vil ha taggen til Workeren i ressursen, så fornyeren lager et token som
bare kan lese Workers-lista (`token-rotator-lookup`, høyst en time), slår opp taggene og sletter det igjen. Finnes ikke
en Worker, lages ikke tokenet. En ny Worker må derfor lages første gang fra PC-en, før den legges i lista.

Workers i `protected` (Konto) kan ikke stå i noen token. Unntaket er publiseringstokenet til Workeren selv: et token med `owns` kan få bare den ene Workeren, og bare ett token kan eie den (`account-deploy`). Det prøves fortsatt mot de andre beskyttede. Hvert nytt token med scope `workers` prøves mot dem før det
tas i bruk, og når det dem, slettes det. Lista godtar ingen rettighet som gjelder alle Workers eller alle
D1-databaser (`Workers Scripts Write`, `Workers Editor`, `D1 Write` og lignende), og heller ikke skriving i alle
R2-bøtter (`Workers R2 Storage Write`) eller i innloggingen (`Access: Identity Providers Write`). De kan ikke snevres
inn, så tokenene i lista har bare Read der. Det som må skrive (en ny database eller bøtte, endret livssyklus eller lås
på en bøtte, endret innlogging, gjenoppretting), gjøres fra PC-en. Objekter i én bøtte går fortsatt med scope `bucket`.

Publiseringen i repoene oppdaterer ikke egne adresser (custom domains): de er satt opp fra før, og
rettighetene til dem gjelder hele kontoen. Ny eller endret adresse gjøres fra PC-en med `npx wrangler deploy`.

## Nye rettigheter på et token som finnes

Har tokenet i dag andre rettigheter enn lista, fornyes det ikke (se over). Er endringen i lista villet, sett
`"allow_rights_change": true` på tokenet. Unntaket gjelder én fornying og slutter så av seg selv, også om det står igjen
i lista: fornyeren lagrer i tilstanden at det er brukt, og rapporten ber deg fjerne det. Står `renew_test` på samme
token, er unntaket brukt når prøven er gjort, og en ny `renew_test` gir et nytt unntak. Uten `renew_test` trenger et
nytt unntak senere et nytt navn i stedet for `true`, for eksempel `"allow_rights_change": "r2-les"`.

Nattesjekken sammenligner hele policyen: rettighetene, virkningen og ressursene (konto, sone, bøtte og antallet
Workers; taggen til hver Worker slås bare opp ved fornying). Den bruker lista fornyeren alt har hentet, så den koster
ingen kall ut.

## Tokens for hånd

Første gang et repo settes opp, eller når fornyeren står, lages tokenene fra den samme lista med
`scripts/tokens.mjs`. Skriptet bruker byggingen og sjekkene til fornyeren (samme rettigheter og ressurser, `check`, og at
de beskyttede Workers ikke nås), og legger verdiene rett i miljøene med `gh`. Lag et oppstartstoken i hovedkontoen
(Account API Tokens Edit og Zone Read, utløp 1 dag), og kjør:

```powershell
cd D:\git\hofstadnet\token-rotator; git pull; npm.cmd ci; node scripts\tokens.mjs --repo status --plan
node scripts\tokens.mjs --repo status --account KONTO-ID
```

`--tokens status-tofu,status-deploy` tar bare dem. De gamle med samme navn står til de går ut, eller til fornyeren
sletter dem ved neste fornying. Miljøene i repoet må finnes (setup.ps1 i repoet lager dem).

## Prøve fornyingen

Sett `"renew_test": "<kort navn>"` på et token i `tokens.json` og publiser. Neste natt fornyes det én gang, uansett
hvor lenge det er igjen, og navnet lagres i tilstanden, så det skjer ikke igjen før du setter et nytt navn. Det gamle
slettes etter overlappen som vanlig. Kjør så jobben som bruker tokenet, og se at den blir grønn.

Med `"renew_after": "<annet token>"` venter prøven til det andre tokenet har hatt sin prøve for minst 20 timer
siden. Da kan én publisering prøve én side først og resten natten etter, når den første er sjekket. Vil du stoppe
resten, fjern `renew_test` fra dem og publiser før neste natt.

## Mange tokens på én natt

Fornyeren går på Workers Free, som tillater 50 kall ut per kjøring. Den teller kallene og fornyer bare så mange tokens
som rekker, og holder igjen nok til slettingen, sitt eget token og rapporten. Resten står som «due» i rapporten og tas
natten etter. Når mange tokens har samme utløpsdato, spres fornyingen derfor over noen netter av seg selv.

## Hvis en kjøring stopper midt i en fornying

Når et nytt token er laget, skriver fornyeren en journal i KV for det tokenet (`inflight/v1/<navn>`). Journalen fjernes
først når tilstanden er lagret. Stopper kjøringen før det, ser fornyeren journalen neste natt. Da er det ukjent hvor
mange hemmeligheter som fikk det nye tokenet, så alle tokenene med det navnet beholdes, og tokenet fornyes på nytt.
Dermed får alle hemmelighetene samme verdi, og de andre slettes etter overlappen. Rapporten sier fra én gang.
