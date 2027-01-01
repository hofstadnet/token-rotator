# token-rotator

Fornyeren av Cloudflare-tokenene som GitHub Actions bruker i hofstadnet. En liten Cloudflare Worker i en egen
Cloudflare-konto som hver natt fornyer tokenene i en fast liste ([tokens.json](tokens.json)), legger de nye verdiene
rett i GitHub-miljøene og melder til [Status](https://status.hofstad.net/) hva som ble gjort. Som sertifikater med
ACME: kort levetid, fornying i god tid, overlapp mellom gammelt og nytt, og varsel bare når noe feiler.

## Slik virker det

```mermaid
flowchart LR
  cron[Hver natt 03:17 UTC] --> R[Fornyeren<br/>egen konto]
  R -- lager og sletter token --> CF[Cloudflare<br/>hovedkontoen]
  R -- skriver hemmeligheter --> GH[GitHub-miljøene<br/>wx, status, airspace, flights, hofstadnet-web, app, knowledge, account]
  R -- rapport uten verdier --> S[Status<br/>logg og e-post]
```

1. For hvert token i lista: er det under 30 dager igjen, lages et nytt med nøyaktig rettighetene i lista og 60
   dagers levetid.
2. Det nye må få svar på kallene i `check`, og avvises på kallene i `deny` og for Workers i `protected`, ellers slettes
   det, og det gamle står urørt.
3. Verdien legges i hemmelighetene i miljøene. Den finnes bare i minnet under kjøringen.
4. Det gamle slettes først 7 dager etter at alle hemmelighetene er skrevet, så jobber som har startet, får gå ferdig,
   og bare når det ikke er brukt de siste to dagene. Brukes det fortsatt (en Worker som ikke er publisert på nytt),
   står det, og rapporten sier fra. «Brukt» regnes fra da akkurat det tokenet ble erstattet, så to fornyinger på rad
   ikke sammenligner med feil generasjon.
5. Har tokenet i dag andre rettigheter enn lista, fornyes det ikke, og du får varsel. Det sjekkes hver natt, ikke bare
   når tokenet skal fornyes, så en feil i lista oppdages med en gang.

| | Levetid | Fornyes | Varsel hvis ikke fornyet |
|---|---|---|---|
| Tokenene i lista (publisering, OpenTofu, state, lesing) | 60 dager | når det er 30 igjen | 21 dager før |
| Fornyerens eget token (bare *Account API Tokens Edit*) | 90 dager | når det er 60 igjen | 21 dager før |
| GitHub-appens token | 1 time | ved hver kjøring | – |

Status sender e-post når en kjøring feiler, og når fornyeren ikke har meldt seg på 48 timer. Da er det fortsatt
minst tre uker til noe går ut.

## Sikkerhet

- **Egen konto.** Publiseringstokenene i hovedkontoen kan endre alle Workere der. Fornyeren ligger derfor i en egen
  konto, så ingen av tokenene den lager, kan nå den.
- **Ingen vei fra GitHub.** Fornyeren publiseres bare fra PC-en til eieren (`scripts/setup.ps1`). Repoet har ingen
  hemmeligheter og ingen publisering i Actions.
- **Smalt token.** Fornyerens eget token har bare *Account API Tokens Edit* i hovedkontoen. Har det flere rettigheter,
  stopper fornyeren. Den lager bare tokens fra lista, aldri med rettigheter til å lage token, endre medlemmer eller
  fakturering (`src/spec.js`), og aldri med lengre levetid enn 90 dager.
- **Smal GitHub-app.** Appen har bare *Environments: Read and write* og er installert bare på repoene i lista. Den kan
  overskrive hemmeligheter, men ikke lese dem.
- **Ingen verdier ut.** Logger og rapporter har bare navn, datoer og resultat.

Beslutningen står i [docs/decisions/0001-fornyer-i-egen-konto.md](docs/decisions/0001-fornyer-i-egen-konto.md).

## Dokumentasjon

- [docs/oppsett.md](docs/oppsett.md): oppsettet én gang, med nøyaktig hvilke rettigheter som krysses av
- [docs/drift.md](docs/drift.md): stoppe fornyeren, trekke tilbake tilgangen, feilsøke og legge til et token

## Kommandoer

| Kommando | Når |
|---|---|
| `npm ci` | Etter kloning og etter endringer i `package-lock.json` |
| `npm run test:unit` | Etter endringer i `src/`, `tokens.json` eller `scripts/` |
| `npm run check` | Før hver pull request: lista og at ingen verdier, nøkler eller id-er er sjekket inn |
| `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1` | Oppsett og hver publisering, bare fra PC-en til eieren |
| `node scripts\tokens.mjs --repo REPO --account KONTO-ID` | Tokenene for ett repo for hånd, fra `tokens.json` (første gang, eller når fornyeren står) |

## Sikkerhetshull

Se [SECURITY.md](SECURITY.md).
