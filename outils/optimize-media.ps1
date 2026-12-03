<#
.SYNOPSIS
    Ré-encode les musiques d'ambiance d'EDUQUEST (Musique/*.mp3) en 96 kbps
    pour réduire le poids disque et la bande passante (~33 Mo -> ~10 Mo)
    sans changer le rendu fonctionnel.

.DESCRIPTION
    Prérequis : ffmpeg installé et accessible dans le PATH
    (Windows : `winget install Gyan.FFmpeg` | Linux/AlwaysData : `ffmpeg` déjà disponible).
    Chaque fichier est ré-encodé dans un fichier temporaire puis remplacé uniquement
    si ffmpeg réussit ET que le fichier résultant est plus léger.

.PARAMETER Bitrate
    Débit cible MP3 (défaut : 96k).

.PARAMETER DryRun
    Simule l'opération sans modifier les fichiers.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File outils/optimize-media.ps1
    powershell -ExecutionPolicy Bypass -File outils/optimize-media.ps1 -Bitrate 96k -DryRun
#>
param(
    [string]$Bitrate = '96k',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$musicDir = Join-Path $root 'Musique'

if (-not (Test-Path $musicDir)) {
    Write-Error "Dossier introuvable : $musicDir"
    exit 1
}

$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpeg) {
    Write-Host "ffmpeg n'est pas installe dans le PATH." -ForegroundColor Yellow
    Write-Host "  Windows   : winget install Gyan.FFmpeg" -ForegroundColor Cyan
    Write-Host "  Linux/SSH : for f in Musique/*.mp3; do ffmpeg -y -i `"`$f`" -vn -c:a libmp3lame -b:a $Bitrate -ac 2 -ar 44100 -map_metadata -1 `"`$f.tmp.mp3`" && mv `"`$f.tmp.mp3`" `"`$f`"; done" -ForegroundColor Cyan
    exit 2
}

$files = Get-ChildItem -Path $musicDir -Filter '*.mp3' | Sort-Object Name
if (-not $files) {
    Write-Host "Aucun fichier MP3 trouve dans $musicDir."
    exit 0
}

[long]$beforeTotal = 0
[long]$afterTotal = 0

foreach ($f in $files) {
    $before = $f.Length
    $beforeTotal += $before
    if ($DryRun) {
        Write-Host ("[DRY-RUN] {0} ({1:N1} Ko) -> {2}" -f $f.Name, ($before / 1KB), $Bitrate)
        $afterTotal += $before
        continue
    }

    $tmp = "$($f.FullName).opt.mp3"
    try {
        & $ffmpeg.Source -y -v error -i $f.FullName -vn -c:a libmp3lame -b:a $Bitrate -ac 2 -ar 44100 -map_metadata -1 $tmp
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $tmp)) {
            throw "ffmpeg a echoue sur $($f.Name)"
        }
        $newLen = (Get-Item $tmp).Length
        if ($newLen -gt 0 -and $newLen -lt $before) {
            Move-Item -Force $tmp $f.FullName
            $afterTotal += $newLen
            $pct = [math]::Round((1 - ($newLen / $before)) * 100, 1)
            Write-Host ("OK {0} : {1:N1} Ko -> {2:N1} Ko (-{3}%)" -f $f.Name, ($before / 1KB), ($newLen / 1KB), $pct) -ForegroundColor Green
        } else {
            Remove-Item -Force $tmp -ErrorAction SilentlyContinue
            $afterTotal += $before
            Write-Host ("SKIP {0} : deja optimal ({1:N1} Ko)" -f $f.Name, ($before / 1KB)) -ForegroundColor DarkGray
        }
    } catch {
        Remove-Item -Force $tmp -ErrorAction SilentlyContinue
        throw
    }
}

$savedKo = [math]::Round(($beforeTotal - $afterTotal) / 1KB, 1)
$savedMo = [math]::Round(($beforeTotal - $afterTotal) / 1MB, 2)
Write-Host ("`nTotal : {0:N2} Mo -> {1:N2} Mo (economie : {2:N1} Ko / {3:N2} Mo)" -f ($beforeTotal / 1MB), ($afterTotal / 1MB), $savedKo, $savedMo) -ForegroundColor Cyan
