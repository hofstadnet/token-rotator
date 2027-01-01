<#
.SYNOPSIS
  Setter opp og publiserer fornyeren i dens egen Cloudflare-konto. Kjøres av eieren fra PC-en, aldri i Actions.

.DESCRIPTION
  1. Sjekker at gh og node finnes, og ber om et kortlivet token for fornyerens konto (ikke hovedkontoen).
  2. Lager KV-lageret for tilstanden hvis det mangler, og publiserer Workeren med den ekte id-en i en lokal kopi av
     oppsettet (.deploy.wrangler.jsonc, ikke i git).
  3. Legger inn hemmelighetene som mangler. Oppstartstokenet og appnøkkelen leses skjult eller fra fil og vises
     aldri. STATE_KEY og REPORT_KEY lages tilfeldig. REPORT_KEY legges også i status (ROTATION_REPORT_KEY), og
     statussiden publiseres på nytt så den tar imot rapportene.
  Med -Mode off eller plan publiseres bare en ny versjon med den modusen. Se docs/oppsett.md.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Mode off
#>
param(
  [ValidateSet('on', 'plan', 'off')][string]$Mode = 'on',
  # Fornyerens konto og sonen hofstad.net i hovedkontoen (32 tegn). Spørres om når de mangler.
  [string]$AccountId,
  [string]$ZoneId,
  # Bytt oppstartstokenet (når fornyerens eget token har gått ut eller er slettet)
  [switch]$NewBootToken,
  # Bytt GitHub-appens nøkkel
  [switch]$NewAppKey
)
$ErrorActionPreference = 'Stop'
$Org = 'hofstadnet'
$Worker = 'hofstadnet-token-rotator'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Read-Secret([string]$Prompt) {
  $s = Read-Host -AsSecureString $Prompt
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function New-RandomB64([int]$Bytes) {
  $b = New-Object byte[] $Bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return [Convert]::ToBase64String($b)
}
# Wrangler kjøres med node direkte. Gjennom npx.ps1 i Windows PowerShell 5.1 kom ikke argumentene fram, og Wrangler
# skrev bare ut hjelpen. Et eget parameternavn (ikke $args) og en fast liste gjør at alt sendes som det står.
function Invoke-Wrangler([string[]]$WranglerArgs) {
  $bin = Join-Path $Root 'node_modules/wrangler/bin/wrangler.js'
  if (-not (Test-Path $bin)) { throw 'Fant ikke Wrangler i node_modules. Kjør npm.cmd ci først.' }
  & node $bin @WranglerArgs
  if ($LASTEXITCODE -ne 0) { throw "wrangler $($WranglerArgs -join ' ') feilet (kode $LASTEXITCODE)." }
}
# Verdien går på stdin, aldri som argument, så den ikke havner i prosesslista eller historikken
function Set-WorkerSecret([string]$Name, [string]$Value) {
  $null = Invoke-Rot 'PUT' "/workers/scripts/$Worker/secrets" @{ name = $Name; text = $Value; type = 'secret_text' }
  Write-Host "  $Name er lagret."
}
# Kall mot fornyerens konto med tokenet for publisering. Feilen viser bare metode, sti og Cloudflares melding.
function Invoke-Rot([string]$Method, [string]$Path, $Body) {
  $p = @{ Method = $Method; Uri = "https://api.cloudflare.com/client/v4/accounts/$script:rot$Path"; Headers = @{ Authorization = "Bearer $env:CLOUDFLARE_API_TOKEN" } }
  if ($null -ne $Body) { $p.ContentType = 'application/json; charset=utf-8'; $p.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress)) }
  try { return Invoke-RestMethod @p } catch {
    $msg = $_.ErrorDetails.Message; if (-not $msg) { $msg = $_.Exception.Message }
    throw "Cloudflare svarte med feil på $Method $Path`: $msg"
  }
}

# GitHub-appen lages med manifest (https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest):
# rettighetene står her, så ingenting krysses av for hånd. Du trykker bare «Create GitHub App». GitHub sender en kode
# tilbake til localhost, og koden byttes mot App ID og nøkkelen, som går rett i Workeren og aldri lagres på disk.
function New-RotatorApp {
  $port = 4350
  $state = -join ((1..16) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
  $manifest = @{
    name = 'HofstadNET Token Rotator'
    url = "https://github.com/$Org/token-rotator"
    description = 'Skriver fornyede Cloudflare-tokens i GitHub-miljøene. Bare Environments: write.'
    redirect_url = "http://localhost:$port/done"
    public = $false
    default_permissions = @{ environments = 'write'; metadata = 'read' }
    default_events = @()
  } | ConvertTo-Json -Compress -Depth 5
  $esc = $manifest.Replace('&', '&amp;').Replace('"', '&quot;').Replace("'", '&#39;').Replace('<', '&lt;').Replace('>', '&gt;')
  $form = "<!doctype html><meta charset=utf-8><title>GitHub-appen</title><p>Sender deg til GitHub ...</p><form id=f method=post action=""https://github.com/organizations/$Org/settings/apps/new?state=$state""><input type=hidden name=manifest value=""$esc""><noscript><button>Fortsett til GitHub</button></noscript></form><script>document.getElementById('f').submit()</script>"
  $l = New-Object Net.HttpListener
  $l.Prefixes.Add("http://localhost:$port/")
  $l.Start()
  try {
    Write-Host '  GitHub åpnes i nettleseren. Sjekk at rettigheten er Environments: Read and write, og trykk Create GitHub App.'
    Start-Process "http://localhost:$port/start"
    $code = $null
    while (-not $code) {
      $ctx = $l.GetContext()
      $q = $ctx.Request.QueryString
      $body = $form
      if ($ctx.Request.Url.AbsolutePath -eq '/done') {
        if ($q['state'] -ne $state -or $q['code'] -notmatch '^[A-Za-z0-9_-]{8,100}$') { $body = '<p>Ugyldig svar fra GitHub. Prøv igjen.</p>' }
        else { $code = $q['code']; $body = '<!doctype html><meta charset=utf-8><p>Appen er laget. Gå tilbake til PowerShell.</p>' }
      }
      $bytes = [Text.Encoding]::UTF8.GetBytes($body)
      $ctx.Response.ContentType = 'text/html; charset=utf-8'
      $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      $ctx.Response.Close()
    }
  } finally { $l.Stop() }
  $json = (& gh api -X POST "app-manifests/$code/conversions") -join "`n"
  if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke hentet appen fra GitHub.' }
  $app = $json | ConvertFrom-Json
  if ($app.pem -notmatch 'BEGIN (RSA )?PRIVATE KEY') { throw 'Svaret fra GitHub hadde ikke nøkkelen.' }
  Write-Host "  Laget appen $($app.slug) (App ID $($app.id))."
  return $app
}

foreach ($c in 'gh', 'node') { if (-not (Get-Command $c -ErrorAction SilentlyContinue)) { throw "Fant ikke $c. Installer det først (docs/oppsett.md)." } }
$npm = if ($env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }
if (-not (Test-Path node_modules/wrangler)) { & $npm ci; if ($LASTEXITCODE -ne 0) { throw 'npm ci feilet.' } }

# 1. Kontoene. Hovedkontoen står som variabel i status. Fornyerens konto skal være en annen.
$main = (& gh variable get CLOUDFLARE_ACCOUNT_ID --repo "$Org/status").Trim()
if ($main -notmatch '^[0-9a-f]{32}$') { throw 'Fant ikke CLOUDFLARE_ACCOUNT_ID i hofstadnet/status. Er du logget inn med gh auth login?' }
$script:rot = if ($AccountId) { $AccountId } else { $env:CLOUDFLARE_ACCOUNT_ID }
if (-not $rot) { $rot = (Read-Host 'ID-en til fornyerens nye konto (32 tegn, står i adressen i dashbordet når kontoen er valgt)').Trim() }
if ($rot -notmatch '^[0-9a-f]{32}$') { throw 'Konto-id-en skal være 32 tegn 0-9 og a-f.' }
if ($rot -eq $main) { throw 'Dette er hovedkontoen. Fornyeren skal ligge i sin egen konto, se docs/oppsett.md punkt 2.' }
$env:CLOUDFLARE_ACCOUNT_ID = $rot
# Wrangler bruker et kortlivet token for fornyerens konto, ikke innlogging i nettleseren. Tokenet når bare den kontoen,
# lagres ikke og trengs bare mens skriptet kjører.
if (-not $env:CLOUDFLARE_API_TOKEN) {
  Write-Host ''
  Write-Host 'Token for publisering i FORNYERENS konto. Siden åpnes nå: Create Token → Custom token → navn token-rotator-deploy,'
  Write-Host 'Permissions: Account · Workers Scripts · Edit og Account · Workers KV Storage · Edit, TTL 1 dag.'
  Start-Process "https://dash.cloudflare.com/$rot/api-tokens"
  $env:CLOUDFLARE_API_TOKEN = Read-Secret 'Tokenet for fornyerens konto'
  if (-not $env:CLOUDFLARE_API_TOKEN) { throw 'Tokenet kan ikke være tomt.' }
}
try {
  $null = Invoke-RestMethod -Uri "https://api.cloudflare.com/client/v4/accounts/$rot/tokens/verify" -Headers @{ Authorization = "Bearer $env:CLOUDFLARE_API_TOKEN" }
} catch { throw 'Tokenet for fornyerens konto virker ikke. Er det laget i fornyerens konto (ikke hovedkontoen), som Account API Token?' }

# 2. KV-lageret og publiseringen. Den ekte id-en står bare i den lokale kopien av oppsettet.
$title = 'token-rotator-state'
# Rett mot API-et: Wrangler skriver annen tekst rundt JSON-en, som ikke kan leses sikkert
$ns = @((Invoke-Rot 'GET' '/storage/kv/namespaces?per_page=100').result | Where-Object { $_.title -eq $title })
if ($ns.Count -eq 0) {
  $null = Invoke-Rot 'POST' '/storage/kv/namespaces' @{ title = $title }
  $ns = @((Invoke-Rot 'GET' '/storage/kv/namespaces?per_page=100').result | Where-Object { $_.title -eq $title })
  Write-Host "Laget KV-lageret $title."
}
if ($ns.Count -ne 1) { throw "Fant ikke ett KV-lager med navnet $title." }
$cfg = (Get-Content -Raw -Encoding UTF8 wrangler.jsonc).Replace('00000000000000000000000000000000', $ns[0].id)
$cfg = $cfg -replace '"MODE": "[a-z]+"', ('"MODE": "' + $Mode + '"')
[IO.File]::WriteAllText((Join-Path $Root '.deploy.wrangler.jsonc'), $cfg, (New-Object Text.UTF8Encoding $false))
# En ny konto har ingen workers.dev-adresse, og uten den godtar ikke Cloudflare cron. Fornyeren svarer ikke der
# (workers_dev er av), men kontoen må ha en.
$sub = $null
try { $sub = (Invoke-Rot 'GET' '/workers/subdomain').result.subdomain } catch { $sub = $null }
if (-not $sub) {
  $name = 'hn-rot-' + (-join ((1..6) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) }))
  $null = Invoke-Rot 'PUT' '/workers/subdomain' @{ subdomain = $name }
  Write-Host "Laget workers.dev-adressen for kontoen ($name), som Cloudflare krever for cron."
}
Write-Host "Publiserer fornyeren med MODE=$Mode ..."
Invoke-Wrangler @('deploy', '--config', '.deploy.wrangler.jsonc')
# Stopp her hvis Workeren ikke finnes etterpå, i stedet for å gå videre til hemmelighetene
try { $null = Invoke-Rot 'GET' "/workers/scripts/$Worker/settings" } catch { throw "Publiseringen gikk ikke: fant ikke Workeren $Worker i fornyerens konto etterpå." }
Write-Host 'Publisert.'
if ($Mode -ne 'on') { Write-Host "Ferdig. Fornyeren står i $Mode. Kjør uten -Mode for å slå den på igjen."; return }

# 3. Hemmelighetene som mangler
# Feiler lesingen, stopper skriptet: ellers kunne STATE_KEY blitt byttet, og fornyeren mistet sitt eget token
$have = @((Invoke-Rot 'GET' "/workers/scripts/$Worker/secrets").result | ForEach-Object { $_.name })
Write-Host ''
Write-Host 'Hemmelighetene (det du skriver, vises ikke):'

if ($NewBootToken -or $have -notcontains 'BOOT_TOKEN') {
  Write-Host '  Oppstartstokenet lages i HOVEDKONTOEN. Siden åpnes nå: Create Token → Custom token → navn token-rotator,'
  Write-Host '  Permissions: Account · Account API Tokens · Edit (ingen andre linjer), TTL 90 dager. Se docs/oppsett.md punkt 3.'
  Start-Process "https://dash.cloudflare.com/$main/api-tokens"
  $boot = Read-Secret '  Oppstartstokenet'
  if (-not $boot) { throw 'Oppstartstokenet kan ikke være tomt.' }
  # Sjekk at det virker og bare kan lage token, før det lagres
  $h = @{ Authorization = "Bearer $boot" }
  $v = Invoke-RestMethod -Uri "https://api.cloudflare.com/client/v4/accounts/$main/tokens/verify" -Headers $h
  $t = Invoke-RestMethod -Uri "https://api.cloudflare.com/client/v4/accounts/$main/tokens/$($v.result.id)" -Headers $h
  $names = @($t.result.policies | ForEach-Object { $_.permission_groups } | ForEach-Object { $_.name })
  $extra = @($names | Where-Object { $_ -notmatch '^Account API Tokens (Write|Edit)$' })
  if ($extra.Count -gt 0 -or $names.Count -eq 0) { throw "Oppstartstokenet har andre rettigheter ($($extra -join ', ')). Lag det på nytt med bare Account API Tokens Edit." }
  Set-WorkerSecret 'BOOT_TOKEN' $boot
  $boot = $null
}
if ($have -notcontains 'ACCOUNT_ID') { Set-WorkerSecret 'ACCOUNT_ID' $main }
if ($have -notcontains 'ZONE_ID') {
  $zone = if ($ZoneId) { $ZoneId } else { (Read-Host '  Zone ID for hofstad.net (hovedkontoen → hofstad.net → Overview, til høyre under API)').Trim() }
  if ($zone -notmatch '^[0-9a-f]{32}$') { throw 'Zone ID skal være 32 tegn 0-9 og a-f.' }
  Set-WorkerSecret 'ZONE_ID' $zone
}
if ($NewAppKey -or $have -notcontains 'GH_APP_KEY') {
  $app = New-RotatorApp
  Set-WorkerSecret 'GH_APP_ID' ([string]$app.id)
  Set-WorkerSecret 'GH_APP_KEY' $app.pem
  $slug = $app.slug
  $app = $null
  Write-Host ''
  Write-Host '  Installer appen nå i siden som åpnes: hofstadnet → Only select repositories →'
  Write-Host '  wx, status, airspace, flights, hofstadnet-web, app, knowledge og account → Install.'
  Start-Process "https://github.com/apps/$slug/installations/new"
  Read-Host '  Trykk Enter når appen er installert' | Out-Null
}
# STATE_KEY byttes aldri her: da kan ikke fornyeren lese sitt eget token lenger
if ($have -notcontains 'STATE_KEY') { Set-WorkerSecret 'STATE_KEY' (New-RandomB64 32) }
# Nøkkelen for rapportene må finnes begge steder. Stoppet en tidligere kjøring etter at den ble lagret i Workeren, men
# før status fikk den, lages et nytt par, så en ny kjøring reparerer oppsettet i stedet for å hoppe over det.
$inStatus = @(& gh secret list --repo "$Org/status" --env production --json name --jq '.[].name' 2>$null) -contains 'ROTATION_REPORT_KEY'
if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke lest hemmelighetene i status (gh secret list). Kjør gh auth login som eier og prøv igjen.' }
if ($have -notcontains 'REPORT_KEY' -or -not $inStatus) {
  $rk = New-RandomB64 32
  Set-WorkerSecret 'REPORT_KEY' $rk
  $rk | & gh secret set ROTATION_REPORT_KEY --repo "$Org/status" --env production | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke lagret ROTATION_REPORT_KEY i status.' }
  $rk = $null
  Write-Host '  ROTATION_REPORT_KEY er lagret i status. Publiserer statussiden på nytt ...'
  & gh workflow run worker.yml --repo "$Org/status" --ref main | Out-Null
}
Write-Host ''
$env:CLOUDFLARE_API_TOKEN = $null
Write-Host 'Du kan slette token-rotator-deploy i fornyerens konto nå. Lag et nytt neste gang du publiserer.'
Write-Host 'Ferdig. Fornyeren kjører hver natt kl. 03:17 UTC og melder til Status (Avansert › Avhengigheter).'
Write-Host 'Du får e-post bare hvis den feiler, eller ikke har kjørt på to døgn.'
