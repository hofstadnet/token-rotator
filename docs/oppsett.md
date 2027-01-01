# Oppsettet én gang

Gjøres av eieren på PC-en, i Windows PowerShell (ikke ISE). Windows stopper `npm` og `npx` som PowerShell-skript, så
bruk `npm.cmd` og `npx.cmd` utenfor skriptet. Nesten alt er kommandoer. Det som må klikkes, er å lage
kontoen, ett token og å trykke «Create» og «Install» for GitHub-appen. Ingen verdier limes inn i noe annet enn
skriptet, og skriptet viser dem aldri.

## 1. Repoet

Lages fra malen, offentlig som de andre repoene: GitHub Free gir bare regelsett for `main` på offentlige repoer, og
koden har ingen hemmeligheter.

```powershell
gh repo create hofstadnet/token-rotator --public --template hofstadnet/repo-template
```

Når koden er slått sammen og repoet står i `github.json` i operations:

```powershell
cd D:\git\hofstadnet\operations; git pull
node scripts/apply-settings.mjs --repo token-rotator --apply
cd D:\git\hofstadnet; gh repo clone hofstadnet/token-rotator; cd token-rotator; npm.cmd ci
```

## 2. Fornyerens egen Cloudflare-konto (klikk)

```powershell
Start-Process https://dash.cloudflare.com/
```

**Create Account** i kontovelgeren øverst til venstre, navn `hofstadnet-token-rotator`. Ingen betalingsmåte, ingen
soner, ingen andre i kontoen. Kopier id-en fra adressen (32 tegn etter `dash.cloudflare.com/`). Bruk passnøkkel eller
to-trinns innlogging på Cloudflare-brukeren (My Profile → Authentication), fordi den nå når begge kontoene.

## 3. Kjør skriptet

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -AccountId KONTO-ID -ZoneId SONE-ID
# bytt KONTO-ID med id-en fra punkt 2 og SONE-ID med Zone ID for hofstad.net
```

Skriptet gjør resten og stopper bare for dette:

0. **Tokenet for publisering** (klikk). Siden for tokenene i **fornyerens** konto åpnes. Create Token → Custom token,
   navn `token-rotator-deploy`, Permissions **Account · Workers Scripts · Edit** og **Account · Workers KV Storage ·
   Edit**, TTL 1 dag. Lim verdien inn (skjult). Det brukes bare mens skriptet kjører, og kan slettes etterpå. Vi bruker
   ikke `wrangler login`, fordi innloggingen i nettleseren gir Wrangler mange flere rettigheter og ikke alltid virker.
1. **Oppstartstokenet** (klikk). Siden for tokenene i hovedkontoen åpnes. Create Token → Custom token:

   | Felt | Verdi |
   |---|---|
   | Token name | `token-rotator` |
   | Permissions | **Account** · **Account API Tokens** · **Edit**. Ingen andre linjer. |
   | Account Resources | Include · hovedkontoen |
   | Client IP Address Filtering | ingen (Workers har skiftende adresser) |
   | TTL | fra i dag, til om 90 dager |

   Lim verdien inn i skriptet (skjult). Skriptet nekter hvis tokenet har flere rettigheter. Fornyeren bytter det selv
   etter en måned.
2. **GitHub-appen** (to klikk). Skriptet lager appen med rettighetene ferdig utfylt (bare *Environments: Read and
   write*). Trykk **Create GitHub App**. App ID og nøkkelen går rett i Workeren og lagres ikke på PC-en. Så åpnes
   installasjonen: **Only select repositories** → `wx`, `status`, `airspace`, `flights`, `hofstadnet-web`, `app`, `knowledge`, `account` → Install. Kommer det et nytt repo i `tokens.json`, legges det til under
   https://github.com/organizations/hofstadnet/settings/installations → HofstadNET Token Rotator → Configure.

Resten gjør skriptet selv: KV-lageret, publiseringen, hemmelighetene, nøkkelen for rapportene i status og ny
publisering av statussiden. Stoppet en kjøring halvveis, reparerer en ny kjøring det som mangler: finnes ikke
`ROTATION_REPORT_KEY` i miljøet `production` i status, lages et nytt nøkkelpar for rapportene. Appen og hemmeligheten står
i `github.json` i operations, så den ukentlige kontrollen der sier fra om en av dem mangler.

## 4. Første natt

Kl. 03:17 UTC kjører fornyeren første gang. Neste morgen viser **Status → Avansert › Avhengigheter › Fornyeren av
tokenene** hva som ble fornyet. Tokenene som alt finnes, tas over og fornyes når det er under 30 dager igjen. Har et
token i dag andre rettigheter enn i `tokens.json`, står det som *Feilet* med forklaring, og du får e-post. Da rettes
lista i en pull request, eller tokenet får `"allow_rights_change": true`, som gjelder én fornying
([drift.md](drift.md#nye-rettigheter-på-et-token-som-finnes)).

De gamle punktene for de samme tokenene i Avhengigheter (de som samler flere tokens på én linje) kan slettes når
fornyeren har meldt seg. De nye heter *Cloudflare-token «navn»* og flyttes av seg selv.
