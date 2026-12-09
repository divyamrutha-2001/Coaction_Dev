# One-step IIS + PM2 setup for the Developer Workbench (non-production demo).
# Run on the IIS server from the unzipped app folder, in an elevated PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\deploy-iis.ps1
# Only touches: this folder's permissions and .env, the IIS site bound to -Port, the ARR proxy switch,
# and the PM2 app named coaction-workbench-backend. Other sites and PM2 apps are left alone.
param(
  [int]$Port = 7073,
  [string]$DemoAdminEmail = 'dvudattu@coactionspecialty.com'
)

$app = $PSScriptRoot
$envFile = Join-Path $app '.env'
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "  OK   $text" -ForegroundColor Green }
function Warn($text) { Write-Host "  WARN $text" -ForegroundColor Yellow }

Step 'Prerequisites'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed or not on PATH.' }
if (-not (Get-Command pm2 -ErrorAction SilentlyContinue)) { throw 'PM2 is not installed (npm install -g pm2).' }
if (-not (Test-Path $envFile)) { throw ".env not found in $app. Copy the server's existing .env here first." }
Ok "node $(node -v), app folder $app"
if (-not (Test-Path (Join-Path $app 'node_modules\dotenv\package.json'))) {
  Warn 'node_modules missing; installing production packages'
  Push-Location $app; npm ci --omit=dev; Pop-Location
}
Ok 'node_modules present'

Step '.env'
$lines = @([IO.File]::ReadAllLines($envFile))
$changed = $false
for ($i = 0; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match '^\s*CATALOG_DIR\s*=') {
    $value = ($lines[$i] -split '=', 2)[1].Trim().Trim('"')
    if ($value -and -not (Test-Path (Join-Path $value 'openapi\*.openapi.json'))) { $lines[$i] = 'CATALOG_DIR='; $changed = $true }
  }
}
if ($changed) { [IO.File]::WriteAllLines($envFile, $lines, $utf8); Ok 'CATALOG_DIR pointed to a folder without OpenAPI specs; cleared so the bundled catalog\ is used' } else { Ok 'CATALOG_DIR is fine' }
$specCount = @(Get-ChildItem (Join-Path $app 'catalog\openapi') -Filter '*.openapi.json' -ErrorAction SilentlyContinue).Count
if ($specCount) { Ok "Bundled catalog has $specCount OpenAPI specs (tags and examples come from these)" } else { Warn 'catalog\openapi has no specs: Context Tags and Examples will be empty' }
$showcase = (Get-Content (Join-Path $app 'ecosystem.config.cjs') -Raw) -match "DEMO_OPEN:\s*'true'"
if ($showcase) {
  Ok 'Open showcase (DEMO_OPEN=true): no sign-in, so no demo password is needed'
} elseif ($lines | Where-Object { $_ -match '^\s*DEMO_ADMINS\s*=\s*\S' }) {
  Ok 'DEMO_ADMINS already set (existing demo password unchanged)'
} else {
  $output = @(node (Join-Path $app 'scripts\demo-admin.mjs') --email $DemoAdminEmail)
  $entry = $output | Where-Object { $_ -match '^\s*DEMO_ADMINS=' } | Select-Object -First 1
  $password = $output | Where-Object { $_ -match '^\s{4}\S+$' -and $_ -notmatch 'DEMO_ADMINS=' } | Select-Object -First 1
  if (-not $entry -or -not $password) { throw 'Could not create the demo administrator credential.' }
  [IO.File]::AppendAllText($envFile, "`r`n# Non-production demo administrator(s)`r`n$($entry.Trim())`r`n", $utf8)
  Ok "Demo administrator created for $DemoAdminEmail"
  Write-Host "`n  DEMO SIGN-IN  email: $DemoAdminEmail   password: $($password.Trim())" -ForegroundColor Magenta
  Write-Host '  Shown once - store it in your password manager. To reset it, delete the DEMO_ADMINS line from .env and rerun this script.' -ForegroundColor Magenta
}

Step 'Folder permissions for IIS'
icacls $app /grant 'IIS_IUSRS:(OI)(CI)RX' /T /Q | Out-Null
icacls $app /grant 'IUSR:(OI)(CI)RX' /T /Q | Out-Null
Ok 'IIS_IUSRS and IUSR can read the app folder'

Step "IIS site on port $Port"
Import-Module WebAdministration -ErrorAction Stop
$dist = Join-Path $app 'dist'
if (-not (Test-Path (Join-Path $dist 'web.config'))) { Copy-Item (Join-Path $app 'web.config') $dist; Ok 'web.config copied into dist' }
$site = Get-Website | Where-Object { @($_.Bindings.Collection | Where-Object { $_.bindingInformation -match ":$($Port):" }).Count -gt 0 } | Select-Object -First 1
if (-not $site) {
  Warn "No IIS site is bound to port $Port. Point your Workbench site's physical path to: $dist"
} else {
  $current = [Environment]::ExpandEnvironmentVariables($site.PhysicalPath).TrimEnd('\')
  if ($current -ne $dist) {
    Set-ItemProperty "IIS:\Sites\$($site.Name)" -Name physicalPath -Value $dist -ErrorAction Stop
    Ok "Site '$($site.Name)' physical path: $current  ->  $dist"
  } else { Ok "Site '$($site.Name)' already serves $dist" }
  try { Restart-WebAppPool -Name $site.applicationPool -ErrorAction Stop; Ok "App pool '$($site.applicationPool)' recycled" } catch { Warn "Could not recycle app pool: $($_.Exception.Message)" }
}
if (Test-Path "$env:SystemRoot\System32\inetsrv\rewrite.dll") { Ok 'URL Rewrite installed' } else { Warn 'URL Rewrite is NOT installed. Install "IIS URL Rewrite 2.1", then rerun.' }
try {
  $proxy = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/proxy' -Name enabled -ErrorAction Stop
  if ($proxy.Value -eq $true) { Ok 'ARR proxy enabled' } else {
    Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/proxy' -Name enabled -Value $true -ErrorAction Stop
    Ok 'ARR proxy was off; enabled'
  }
} catch { Warn 'Application Request Routing (ARR) is NOT installed. Install ARR 3.0, then rerun (needed for /api).' }

Step 'Backend (PM2)'
Push-Location $app
cmd /c "pm2 delete coaction-workbench-backend >nul 2>&1"
cmd /c "pm2 start ecosystem.config.cjs >nul 2>&1"
cmd /c "pm2 save >nul 2>&1"
Pop-Location
$healthy = $false
for ($i = 1; $i -le 24 -and -not $healthy; $i++) {
  try { $healthy = (Invoke-RestMethod http://localhost:8787/api/health -TimeoutSec 5).ok -eq $true } catch { Start-Sleep -Seconds 5 }
}
if ($healthy) { Ok 'Backend healthy on :8787' } else {
  Warn 'Backend did not become healthy. Last log lines:'
  cmd /c "pm2 logs coaction-workbench-backend --lines 30 --nostream"
}

if ($healthy) {
  Step 'Sign-in mode and profiles'
  try {
    $cfg = Invoke-RestMethod http://localhost:8787/api/auth/config -TimeoutSec 15
    Ok "Auth mode: $($cfg.mode)   open showcase: $($cfg.showcase)   read-only: $($cfg.readOnly)"
    if ($cfg.personas) {
      $profiles = @(Invoke-RestMethod http://localhost:8787/api/auth/dev/personas -TimeoutSec 15)
      if ($profiles.Count -ge 3) { Ok "Profiles: $(($profiles | ForEach-Object { $_.label }) -join ', ')" }
      else { Warn "Only $($profiles.Count) profile(s) found: $(($profiles | ForEach-Object { $_.label }) -join ', '). The database needs the admin, dev.employee@coactionspecialty.com and a Stratosure EXTERNAL_DEVELOPER (all active)." }
    } else { Warn 'Profile switching is off. Check AUTH_MODE / WORKBENCH_ENV in ecosystem.config.cjs.' }
  } catch { Warn "Could not read sign-in configuration: $($_.Exception.Message)" }
}

Step 'Through IIS'
foreach ($path in '/', '/api/health', '/api/auth/config') {
  try {
    $r = Invoke-WebRequest -UseBasicParsing "http://localhost:$Port$path" -TimeoutSec 30
    Ok "$path -> $($r.StatusCode)"
  } catch {
    $resp = $_.Exception.Response
    if ($resp) {
      $detail = (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd() -replace '<[^>]+>', ' ' -replace '\s+', ' '
      $why = ($detail | Select-String -Pattern 'HTTP Error [0-9.]+[^.]*|Config Error.{0,160}|Config File.{0,120}' -AllMatches | ForEach-Object { $_.Matches.Value }) -join ' | '
      Warn "$path -> $([int]$resp.StatusCode) $why"
    } else { Warn "$path -> $($_.Exception.Message)" }
  }
}

if ($showcase) {
  Write-Host "`nOpen http://<your site address>:$Port/ - no sign-in. Use the avatar menu (top right) to switch profiles." -ForegroundColor Cyan
} else {
  Write-Host "`nOpen http://<your site address>:$Port/ , sign in with the demo administrator, then use the avatar menu to switch profiles." -ForegroundColor Cyan
}
