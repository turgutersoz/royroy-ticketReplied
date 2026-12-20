# TicketReplied güncellemesini uygular: Discord kapanır, Vencord yeniden derlenir, istemciler açılır.
param(
    [Parameter(Mandatory = $true)][string]$VencordRoot,
    [Parameter(Mandatory = $true)][string]$BackupDir,
    [Parameter(Mandatory = $true)][string]$PluginDir,
    [Parameter(Mandatory = $true)][string]$JobFile,
    [Parameter(Mandatory = $true)][string]$LogFile
)

$ErrorActionPreference = "Stop"

function Write-Log([string]$Message) {
    $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $user = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = @($machine, $user, $env:Path) -join ";"
    foreach ($extra in @(
        "$env:ProgramFiles\nodejs",
        "$env:LOCALAPPDATA\Programs\node",
        "$env:APPDATA\npm"
    )) {
        if ((Test-Path $extra) -and ($env:Path -notlike "*$extra*")) {
            $env:Path = "$extra;$env:Path"
        }
    }
}

function Restore-Backup {
    if (!(Test-Path $BackupDir)) { return }
    Write-Log "Yedek geri aliniyor: $BackupDir"
    if (Test-Path $PluginDir) { Remove-Item -Recurse -Force $PluginDir }
    Copy-Item -Recurse -Force $BackupDir $PluginDir
}

try {
    Write-Log "Guncelleme basladi. Kok=$VencordRoot"
    Start-Sleep -Seconds 2

    $job = $null
    if (Test-Path $JobFile) {
        $job = Get-Content $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
    }

    $clients = @(
        @{ Proc = "Discord"; Update = "$env:LOCALAPPDATA\Discord\Update.exe"; Start = "Discord.exe" },
        @{ Proc = "DiscordCanary"; Update = "$env:LOCALAPPDATA\DiscordCanary\Update.exe"; Start = "DiscordCanary.exe" },
        @{ Proc = "DiscordPTB"; Update = "$env:LOCALAPPDATA\DiscordPTB\Update.exe"; Start = "DiscordPTB.exe" }
    )

    $relaunch = @()
    if ($job -and $job.relaunch) { $relaunch = @($job.relaunch) }

    foreach ($c in $clients) {
        Get-Process -Name $c.Proc -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }

    $deadline = (Get-Date).AddSeconds(40)
    do {
        $left = Get-Process -Name Discord, DiscordCanary, DiscordPTB -ErrorAction SilentlyContinue
        if (!$left) { break }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)

    if (Get-Process -Name Discord, DiscordCanary, DiscordPTB -ErrorAction SilentlyContinue) {
        throw "Discord surecleri kapanmadi"
    }
    Write-Log "Discord kapandi"

    $dist = Join-Path $VencordRoot "dist"
    if (Test-Path $dist) {
        Get-ChildItem $dist -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.IsReadOnly = $false }
    }

    Refresh-Path
    if (!(Get-Command node -ErrorAction SilentlyContinue)) {
        throw "Node.js bulunamadi. Guncelleme icin Node.js 22+ gerekli."
    }

    Push-Location $VencordRoot
    try {
        $env:GIT_CONFIG_COUNT = "1"
        $env:GIT_CONFIG_KEY_0 = "safe.directory"
        $env:GIT_CONFIG_VALUE_0 = "*"
        Write-Log "Build basliyor"
        & node ".\scripts\build\build.mjs"
        if ($LASTEXITCODE -ne 0) { throw "Vencord build basarisiz (exit $LASTEXITCODE)" }
        Write-Log "Build tamam"
    } finally {
        Pop-Location
    }

    foreach ($c in $clients) {
        if ($relaunch -contains $c.Proc -and (Test-Path $c.Update)) {
            Start-Process -FilePath $c.Update -ArgumentList "--processStart", $c.Start
            Write-Log "$($c.Proc) yeniden acildi"
            Start-Sleep -Seconds 2
        }
    }

    Write-Log "Guncelleme tamam"
    exit 0
} catch {
    Write-Log ("HATA: " + $_.Exception.Message)
    try { Restore-Backup } catch { Write-Log ("Yedek geri alinamadi: " + $_.Exception.Message) }
    try {
        Push-Location $VencordRoot
        & node ".\scripts\build\build.mjs" | Out-Null
        Pop-Location
    } catch { }

    $relaunch = @()
    if (Test-Path $JobFile) {
        try {
            $job = Get-Content $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($job.relaunch) { $relaunch = @($job.relaunch) }
        } catch { }
    }
    foreach ($pair in @(
        @{ Proc = "Discord"; Update = "$env:LOCALAPPDATA\Discord\Update.exe"; Start = "Discord.exe" },
        @{ Proc = "DiscordCanary"; Update = "$env:LOCALAPPDATA\DiscordCanary\Update.exe"; Start = "DiscordCanary.exe" },
        @{ Proc = "DiscordPTB"; Update = "$env:LOCALAPPDATA\DiscordPTB\Update.exe"; Start = "DiscordPTB.exe" }
    )) {
        if ($relaunch -contains $pair.Proc -and (Test-Path $pair.Update)) {
            Start-Process -FilePath $pair.Update -ArgumentList "--processStart", $pair.Start
        }
    }
    exit 1
}
