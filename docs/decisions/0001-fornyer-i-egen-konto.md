# 0001: Fornyeren i egen Cloudflare-konto

- **Status:** Vedtatt (desember 2026)

## Bakgrunn

Tokenene GitHub Actions bruker mot Cloudflare, ble laget med `setup.ps1` på PC-en, med 180–365 dagers levetid, og
måtte fornyes for hånd. Eieren vil at fornyingen går av seg selv, uten godkjenning, med kortere levetid og varsel
bare når noe feiler, som sertifikater.

Cloudflare har ikke innlogging fra GitHub Actions uten lagret token (OIDC), så tokenene kan ikke fjernes. Den som
fornyer, trenger et token som kan lage token. Det er mer verdt å stjele enn tokenene det fornyer.

## Vurdert

1. **Jobb i GitHub Actions** i et eget repo, med tokenet i et miljø bare `main` får bruke. Enkelt, men da kan
   GitHub-tilgang gi tokenet som lager token.
2. **Jobb i GitHub med godkjenning per runde.** Tryggere, men ikke automatisk. Eieren sa nei.
3. **Worker i hovedkontoen.** Publiseringstokenene kan endre alle Workere i kontoen, også fornyeren og
   oppsettet dens.
4. **Worker i egen konto, publisert fra PC-en** (valgt).

## Beslutning

- Fornyeren er en Worker i en egen Cloudflare-konto uten andre tjenester, og publiseres bare fra PC-en.
- Eget token i hovedkontoen med bare *Account API Tokens Edit*, 90 dager, byttet av fornyeren selv. Fornyeren
  stopper hvis det har flere rettigheter.
- Fast liste i `tokens.json`, bygd inn ved publisering. Ingen rettigheter til å lage token, medlemmer eller
  fakturering, høyst 90 dager.
- GitHub-app med bare *Environments: Read and write* på repoene i lista.
- Levetid 60 dager, fornying ved 30 dager igjen, 7 dagers overlapp, varsel 21 dager før.
- Rapport til Status signert med HMAC. Status varsler ved feil og etter 48 timer uten rapport.

## Følger

- Ingen manuelle steg for Cloudflare-tokenene i lista etter oppsettet.
- Cloudflare-innloggingen til eieren når begge kontoene og må ha passnøkkel eller to-trinns innlogging.
- Endringer i lista krever publisering fra PC-en.
- Nøkler hos andre (Google-klienten, appnøklene i GitHub, NOTAM, kopien utenfor Cloudflare) fornyes fortsatt for
  hånd, med varsel fra Avhengigheter.
