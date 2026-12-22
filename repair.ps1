# TicketReplied onarim / guncelleme (Discord disinda calisir).
# Kullanim (PowerShell):
#   irm https://raw.githubusercontent.com/turgutersoz/royroy-ticketReplied/main/repair.ps1 | iex
# veya:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\repair.ps1
# Not: Windows PS 5.1 icin bu dosyada yalniz ASCII var.

param(
    [string]$VencordRoot = "",
    [ValidateSet("stable", "canary", "ptb", "both", "all", "none")]
    [string]$Branch = "both"
)

$ErrorActionPreference = "Stop"
$Repo = "turgutersoz/royroy-ticketReplied"
$BranchName = "main"
$PluginFolder = "royroy-ticketReplied"

function Say([string]$Message, [string]$Color = "Cyan") {
    Write-Host $Message -ForegroundColor $Color
}

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $user = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = @($machine, $user, $env:Path) -join ";"
    foreach ($extra in @(
        "$env:ProgramFiles\nodejs",
        "$env:LOCALAPPDATA\Programs\node",
        "$env:ProgramFiles\Git\cmd",
        "$env:ProgramFiles\Git\bin"
    )) {
        if ((Test-Path $extra) -and ($env:Path -notlike "*$extra*")) {
            $env:Path = "$extra;$env:Path"
        }
    }
}

function Test-VencordRoot([string]$Root) {
    if ([string]::IsNullOrWhiteSpace($Root)) { return $false }
    return (Test-Path (Join-Path $Root "package.json")) -and
        (Test-Path (Join-Path $Root "scripts\build\build.mjs")) -and
        (Test-Path (Join-Path $Root "src"))
}

function Get-RootFromAsar([string]$AsarPath) {
    if (!(Test-Path $AsarPath)) { return $null }
    try {
        $text = [System.IO.File]::ReadAllText($AsarPath)
        if ($text -match 'require\("([^"]+patcher\.js)"\)') {
            $patcher = $Matches[1] -replace "\\\\", "\"
            $root = Split-Path (Split-Path $patcher -Parent) -Parent
            if (Test-VencordRoot $root) { return $root }
        }
    } catch { }
    return $null
}

function Find-VencordRoot {
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($c in @(
        $VencordRoot,
        (Join-Path $env:USERPROFILE "Vencord-TicketReplied"),
        (Join-Path $env:USERPROFILE "Vencord-RoyRoy"),
        (Join-Path $env:USERPROFILE "Vencord"),
        (Join-Path $PSScriptRoot "..\..\.."),
        (Join-Path $PSScriptRoot "..\..\..\..")
    )) {
        if ($c) { $candidates.Add([string]$c) }
    }

    foreach ($discordDir in @(
        "$env:LOCALAPPDATA\Discord",
        "$env:LOCALAPPDATA\DiscordCanary",
        "$env:LOCALAPPDATA\DiscordPTB"
    )) {
        if (!(Test-Path $discordDir)) { continue }
        $app = Get-ChildItem $discordDir -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like "app-*" } |
            Sort-Object Name -Descending |
            Select-Object -First 1
        if (!$app) { continue }
        $fromAsar = Get-RootFromAsar (Join-Path $app.FullName "resources\app.asar")
        if ($fromAsar) { $candidates.Add($fromAsar) }
    }

    foreach ($c in $candidates) {
        try {
            $resolved = [System.IO.Path]::GetFullPath($c)
            if (Test-VencordRoot $resolved) { return $resolved }
        } catch { }
    }
    return $null
}

function Get-Raw([string]$File, [string]$Stamp) {
    $url = "https://raw.githubusercontent.com/$Repo/$BranchName/${File}?t=$Stamp"
    return (Invoke-WebRequest -Uri $url -UseBasicParsing).Content
}

Say "==> TicketReplied onarim basladi"

Refresh-Path
if (!(Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js bulunamadi. https://nodejs.org adresinden 22+ kur, sonra bu betigi tekrar calistir."
}

$root = Find-VencordRoot
if (!$root) {
    throw @"
Vencord kaynak klasoru bulunamadi.
Once portable kurulum yap (install.cmd) veya betigi soyle calistir:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\repair.ps1 -VencordRoot `"C:\yol\Vencord`"
"@
}
Say "Vencord: $root" "Green"

$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$manifestRaw = Get-Raw "version.json" $stamp
$manifest = $manifestRaw | ConvertFrom-Json
$version = [string]$manifest.version
$files = @($manifest.files)
if ($files.Count -lt 1) { throw "version.json dosya listesi bos" }
if ($files -notcontains "repair.ps1") { $files += "repair.ps1" }

$dest = Join-Path $root "src\userplugins\$PluginFolder"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Say "==> GitHub $version indiriliyor..."
foreach ($file in $files) {
    if ($file -notmatch '^[A-Za-z0-9._-]+\.(tsx?|css|json|ps1)$') {
        throw "Izin verilmeyen dosya: $file"
    }
    $body = Get-Raw $file $stamp
    if ([string]::IsNullOrWhiteSpace($body)) { throw "Bos dosya: $file" }
    $out = Join-Path $dest $file
    [System.IO.File]::WriteAllText($out, $body, [System.Text.UTF8Encoding]::new($false))
    Say "  + $file"
}

$index = Get-Content (Join-Path $dest "index.tsx") -Raw -Encoding UTF8
if ($index -notmatch 'name:\s*"TicketReplied"') { throw "Indirilen index.tsx TicketReplied degil" }

Say "==> Discord kapatiliyor (build kilitlenmesin)..."
Get-Process -Name Discord, DiscordCanary, DiscordPTB -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

$dist = Join-Path $root "dist"
if (Test-Path $dist) {
    Get-ChildItem $dist -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.IsReadOnly = $false }
}

Say "==> pnpm install / build..."
Push-Location $root
try {
    $env:GIT_CONFIG_COUNT = "1"
    $env:GIT_CONFIG_KEY_0 = "safe.directory"
    $env:GIT_CONFIG_VALUE_0 = "*"
    corepack enable 2>$null | Out-Null
    if (Test-Path "pnpm-lock.yaml") {
        corepack pnpm install
        if ($LASTEXITCODE -ne 0) { throw "pnpm install basarisiz" }
    }
    corepack pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build basarisiz" }
} finally {
    Pop-Location
}

$cli = Join-Path $root "dist\Installer\VencordInstallerCli.exe"
if ((Test-Path $cli) -and $Branch -ne "none") {
    $env:VENCORD_USER_DATA_DIR = $root
    $env:VENCORD_DEV_INSTALL = "1"
    $branches = @()
    switch ($Branch) {
        "both" { $branches = @("stable", "canary") }
        "all" { $branches = @("stable", "canary", "ptb") }
        default { $branches = @($Branch) }
    }
    foreach ($b in $branches) {
        $discordName = switch ($b) {
            "stable" { "Discord" }
            "canary" { "DiscordCanary" }
            "ptb" { "DiscordPTB" }
        }
        if (!(Test-Path "$env:LOCALAPPDATA\$discordName")) {
            Say "  ! $b yok, atlandi" "Yellow"
            continue
        }
        Say "==> Inject: $b"
        & $cli -install -branch $b
        if ($LASTEXITCODE -ne 0) { Say "  ! Inject uyarisi: $b (exit $LASTEXITCODE)" "Yellow" }
    }
}

Say ""
Say "Tamam. TicketReplied $version kuruldu." "Green"
Say "Discord'u ac; Ayarlar > TicketReplied > Guncelle artik calismali."
Say "Log gerekirse bu pencereyi kapatma."
