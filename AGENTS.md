# AGENTS.md

Instruksjoner for kodeagenter og andre som jobber i repoet. Beskrivelsen av prosjektet står i [README.md](README.md).

## Prosjektet

Fornyeren av Cloudflare-tokenene i hofstadnet: en Worker i en egen Cloudflare-konto som hver natt fornyer tokenene i
`tokens.json`, skriver verdiene i GitHub-miljøene og melder til Status.

## Kommandoer

| Kommando | Når |
|---|---|
| `npm ci` | Etter kloning og etter endringer i `package-lock.json` |
| `npm run test:unit` | Etter endringer i `src/`, `tokens.json` eller `scripts/` |
| `npm run check` | Før hver pull request |

## Regler

- Følg de felles retningslinjene i https://github.com/hofstadnet/guidelines.
- Alle endringer går via pull request med grønne sjekker. Ikke push til `main`.
- Oppdater dokumentasjonen i samme pull request som endringen.
- **Ingen publisering fra GitHub.** Ingen arbeidsflyt skal få hemmeligheter, tokens til Cloudflare eller lov til å
  publisere. Fornyeren publiseres bare av eieren med `scripts/setup.ps1`.
- Fornyeren lager bare tokens fra `tokens.json`, med rettighetene der. Reglene i `src/spec.js` (ingen rettigheter
  til å lage token, medlemmer eller fakturering, høyst 90 dager) skal ikke svekkes.
- Verdier, id-er og nøkler logges, rapporteres eller lagres aldri i klartekst. Bare navn, datoer og resultat.
- Nye avhengigheter bare når det ikke går uten. npm-oppdateringer slås aldri sammen automatisk.
- Rapporten til Status følger `hofstadnet-rotation/1` (`src/rotate.js` og `worker/src/rotation.js` i status). Endres
  den, endres begge samtidig.
- Tester bruker oppdiktede id-er og adresser på `example.invalid`.
- Valg som binder tjenesten for lengre tid, får et beslutningsnotat i [docs/decisions/](docs/decisions/).
