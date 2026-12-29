# 0002: Publiseringstokens bare for egne Workers, og ingen skriving i D1

- **Status:** Vedtatt (desember 2026, eieren: «Ta alle 4 ja»)

## Bakgrunn

Cloudflare har fra høsten 2026 rettigheter for utvalgte Workers (*Individual Workers*), som bare gjelder Workers som
finnes. Før det måtte et publiseringstoken ha rettigheten for alle Workers i kontoen. D1 har ikke noe tilsvarende:
en rettighet til å skrive i D1 gjelder alle databasene.

## Beslutning

- Publiseringstokenene i lista har scope `workers`: *Individual Workers Editor* bare for Workers repoet publiserer.
- `protected` i `tokens.json` er Workers ingen token i lista får (Konto). Hvert nytt token prøves mot dem og brukes
  ikke hvis det når dem.
- Ingen token i lista får rettigheter for alle Workers eller `D1 Write`. OpenTofu og publiseringen leser D1, og det som
  må skrive i en database, gjøres fra PC-en.
- Heller ikke `Workers R2 Storage Write` (alle bøttene, også sikkerhetskopiene) eller `Access: Identity Providers Write`
  (innloggingen). OpenTofu leser dem, og endringer gjøres fra PC-en. Lagt til etter at første overgang var sjekket.
- Publiseringen oppdaterer ikke egne adresser (custom domains), for de rettighetene gjelder hele kontoen.
- Overgangen prøves på Luftrom først (`renew_after`), og de andre tokenene fornyes natten etter.

## Konsekvenser

- En ny Worker, en ny adresse eller en ny database lages første gang fra PC-en.
- Konto publiseres med sitt eget token, som ikke står i lista.
- Cloudflare dokumenterer ikke ressursnøkkelen for én Worker i API-et. Feiler den, lages ikke tokenet, det gamle står,
  og rapporten sier fra.
