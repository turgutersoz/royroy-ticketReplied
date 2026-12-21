# TicketReplied guncellemesini uygular: Discord kapanir, Vencord yeniden derlenir, istemciler acilir.
# Not: Windows PowerShell 5.1 BOM'suz dosyayi ANSI okur; bu yuzden betikte yalniz ASCII karakter var.
param(
    [Parameter(Mandatory = $true)][string]$VencordRoot,
    [Parameter(Mandatory = $true)][string]$BackupDir,
    [Parameter(Mandatory = $true)][string]$PluginDir,
    [Parameter(Mandatory = $true)][string]$JobFile,
    [Parameter(Mandatory = $true)][string]$LogFile,
    [string]$ReadyFile = "",
    [switch]$Detached
)

$ErrorActionPreference = "Stop"

function Write-Log([string]$Message) {
    $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
    try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch { }
}

function Say([string]$Message, [string]$Color = "Gray") {
    Write-Log $Message
    if ($Detached) { Write-Host $Message -ForegroundColor $Color }
}

# 1) Discord'dan BAGIMSIZ calis. Bu betik Discord'un alt sureci olarak baslar; Discord kapaninca
#    Windows alt surecleri de oldurebilir (guncelleme yarida kalir, Discord bir daha acilmaz).
#    WMI ile yeni ve bagimsiz bir kopya acilir, bu kopya hemen cikar.
if (-not $Detached) {
    Write-Log "Baslatici calisti, bagimsiz kopya aciliyor"
    try {
        $argList = @(
            "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $MyInvocation.MyCommand.Path,
            "-VencordRoot", $VencordRoot, "-BackupDir", $BackupDir, "-PluginDir", $PluginDir,
            "-JobFile", $JobFile, "-LogFile", $LogFile, "-ReadyFile", $ReadyFile, "-Detached"
        )
        $cmd = "powershell.exe " + (($argList | ForEach-Object { '"' + $_ + '"' }) -join " ")
        $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]1 }
        $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = $cmd; CurrentDirectory = $VencordRoot; ProcessStartupInformation = $si
        }
        if ($r.ReturnValue -eq 0) {
            Write-Log ("Bagimsiz kopya acildi (pid " + $r.ProcessId + ")")
            exit 0
        }
        Write-Log ("WMI baslatma basarisiz (kod " + $r.ReturnValue + "), ayni surecte devam ediliyor")
    } catch {
        Write-Log ("WMI baslatma hatasi: " + $_.Exception.Message + " - ayni surecte devam ediliyor")
    }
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
    Say "Eski surum geri yukleniyor: $BackupDir" "Yellow"
    if (Test-Path $PluginDir) { Remove-Item -Recurse -Force $PluginDir }
    Copy-Item -Recurse -Force $BackupDir $PluginDir
}

$clients = @(
    @{ Proc = "Discord"; Update = "$env:LOCALAPPDATA\Discord\Update.exe"; Start = "Discord.exe" },
    @{ Proc = "DiscordCanary"; Update = "$env:LOCALAPPDATA\DiscordCanary\Update.exe"; Start = "DiscordCanary.exe" },
    @{ Proc = "DiscordPTB"; Update = "$env:LOCALAPPDATA\DiscordPTB\Update.exe"; Start = "DiscordPTB.exe" }
)

# Hangi istemciler yeniden acilacak: Discord'un verdigi liste + su an acik olanlar (yollariyla)
$relaunch = @()
$exePaths = @{}
$jobKnown = $false
if (Test-Path $JobFile) {
    try {
        $job = Get-Content $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $jobKnown = $true
        if ($job.relaunch) { $relaunch = @($job.relaunch) }
    } catch { }
}
foreach ($p in @(Get-Process -Name Discord, DiscordCanary, DiscordPTB -ErrorAction SilentlyContinue)) {
    if ($relaunch -notcontains $p.ProcessName) { $relaunch += $p.ProcessName }
    try { if ($p.Path -and !$exePaths[$p.ProcessName]) { $exePaths[$p.ProcessName] = $p.Path } } catch { }
}
# Liste hic yoksa (eski surum bilgi vermedi): kurulu ana Discord'u ac
if (-not $jobKnown -and $relaunch.Count -eq 0 -and (Test-Path $clients[0].Update)) { $relaunch = @("Discord") }

function Start-Clients {
    foreach ($c in $clients) {
        if ($relaunch -notcontains $c.Proc) { continue }
        try {
            if (Test-Path $c.Update) {
                Start-Process -FilePath $c.Update -ArgumentList "--processStart", $c.Start
            } elseif ($exePaths[$c.Proc]) {
                Start-Process -FilePath $exePaths[$c.Proc]
            } else {
                Say "$($c.Proc) bulunamadi, elle ac" "Yellow"
                continue
            }
            Say "$($c.Proc) yeniden acildi" "Green"
            Start-Sleep -Seconds 2
        } catch {
            Say ("$($c.Proc) acilamadi: " + $_.Exception.Message) "Yellow"
        }
    }
}

try {
    if ($Detached) {
        try { $Host.UI.RawUI.WindowTitle = "TicketReplied guncelleme" } catch { }
        Write-Host "TicketReplied guncelleniyor - bu pencereyi kapatma." -ForegroundColor Cyan
        Write-Host ""
    }
    Say "Guncelleme basladi. Kok=$VencordRoot"
    if ($ReadyFile) { try { Set-Content -Path $ReadyFile -Value (Get-Date -Format o) -Encoding ASCII } catch { } }
    Say ("Yeniden acilacak: " + ($(if ($relaunch.Count) { $relaunch -join ", " } else { "(yok)" })))
    Start-Sleep -Seconds 2

    Say "Discord kapatiliyor..."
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
    Say "Discord kapandi"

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
        Say "Vencord derleniyor (biraz surebilir)..." "Cyan"
        # 5.1'de stderr satirlari hata kaydina donusur; "Stop" iken ilk uyari derlemeyi keserdi
        $ErrorActionPreference = "Continue"
        $out = & node ".\scripts\build\build.mjs" 2>&1
        $code = $LASTEXITCODE
        $ErrorActionPreference = "Stop"
        $out | ForEach-Object { Write-Log ("  " + $_) }
        if ($code -ne 0) { throw "Vencord derlemesi basarisiz (exit $code)" }
        Say "Derleme tamam" "Green"
    } finally {
        Pop-Location
    }

    Start-Clients
    Say "Guncelleme tamam" "Green"
    if ($Detached) { Start-Sleep -Seconds 3 }
    exit 0
} catch {
    $err = $_.Exception.Message
    Say ("HATA: " + $err) "Red"
    try { Restore-Backup } catch { Say ("Yedek geri alinamadi: " + $_.Exception.Message) "Red" }
    $ErrorActionPreference = "Continue"
    try {
        Push-Location $VencordRoot
        Refresh-Path
        & node ".\scripts\build\build.mjs" 2>&1 | ForEach-Object { Write-Log ("  " + $_) }
        Pop-Location
    } catch { }
    Start-Clients
    if ($Detached) {
        Write-Host ""
        Write-Host "Guncelleme basarisiz: $err" -ForegroundColor Red
        Write-Host "Ayrinti: $LogFile" -ForegroundColor Red
        Write-Host "Bu pencere 60 sn sonra kapanacak." -ForegroundColor Red
        Start-Sleep -Seconds 60
    }
    exit 1
}
