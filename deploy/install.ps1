# Installs Inkling on Windows from the files of one release: no Git, no WSL shell, only Docker Desktop (docs/adr/3201-*).
#
#   irm https://prove1352.github.io/inkling/install.ps1 | iex
#
# Read it first:  irm https://prove1352.github.io/inkling/install.ps1 -OutFile install.ps1 ; notepad install.ps1
#                 powershell -ExecutionPolicy Bypass -File install.ps1
#
# It downloads the files listed in deploy/files.sha256 of the release into %USERPROFILE%\inkling, checks every checksum
# and runs deploy\inkling.ps1 setup: a .env with generated secrets, then docker compose up, for this computer only.
# A folder that holds something else is left alone. Needs no administrator rights.
#
# Options (or the environment variable): -Dir (INKLING_DIR), -Version X.Y.Z (INKLING_RELEASE), -Lang en|ko (INKLING_LANG),
# -Port (INKLING_PORT), -Name (INKLING_NAME), -Yes (INKLING_YES=1), -SkipChecks. A server with a domain: use Linux and install.sh.
# INKLING_FILES_URL takes the files from another place (tests, a mirror); with it -Version is required.
#
# This file is ASCII only: Windows PowerShell 5.1 does not read a downloaded script as UTF-8. The Korean messages are
# therefore written as \u escapes, each next to the English one.
param([string]$Dir, [string]$Version, [string]$Lang, [string]$Port, [string]$Name, [switch]$Yes, [switch]$SkipChecks, [string]$Fetch, [string]$To)

function Install-Inkling {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $repo = 'https://github.com/PROVE1352/inkling'
  $raw = 'https://raw.githubusercontent.com/PROVE1352/inkling'
  if (-not $Lang) { $Lang = $env:INKLING_LANG }
  if ($Lang -ne 'en' -and $Lang -ne 'ko') { if ((Get-UICulture).Name -like 'ko*') { $Lang = 'ko' } else { $Lang = 'en' } }
  # {0} and {1} are filled in after the escapes are read: a Windows path has backslashes of its own.
  function Text([string]$en, [string]$ko, $a, $b) { if ($Lang -eq 'ko') { [regex]::Unescape($ko) -f $a, $b } else { $en -f $a, $b } }
  function Stop-Here([string]$en, [string]$ko, $a, $b) { throw (New-Object System.OperationCanceledException (Text $en $ko $a $b)) }
  function Get-File([string]$url, [string]$file) { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file -TimeoutSec 60 }

  # Downloads one release into an empty folder and returns only when every file is right.
  function Get-Release([string]$v, [string]$folder) {
    if ($env:INKLING_FILES_URL) { $base = $env:INKLING_FILES_URL } else { $base = "$raw/v$v" }
    if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
    New-Item -ItemType Directory -Force -Path (Join-Path $folder 'deploy') | Out-Null
    $list = Join-Path $folder 'deploy/files.sha256'
    try { Get-File "$base/deploy/files.sha256" $list } catch {
      Stop-Here 'Cannot download Inkling {0} from {1}. Check the internet connection. Releases before 0.45 cannot be installed this way.' 'Inkling {0}\uc744(\ub97c) \ubc1b\uc9c0 \ubabb\ud588\uc2b5\ub2c8\ub2e4({1}). \uc778\ud130\ub137 \uc5f0\uacb0\uc744 \ud655\uc778\ud558\uc138\uc694. 0.45\ubcf4\ub2e4 \uc624\ub798\ub41c \ubc84\uc804\uc740 \uc774 \ubc29\ubc95\uc73c\ub85c \uc124\uce58\ud560 \uc218 \uc5c6\uc2b5\ub2c8\ub2e4.' $v $base
    }
    $lines = @([IO.File]::ReadAllLines($list) | Where-Object { $_ })
    if ($lines.Count -eq 0 -or @($lines | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}  [A-Za-z0-9._][A-Za-z0-9._/-]*$' -or $_.Contains('..') }).Count) {
      Stop-Here 'The file list of Inkling {0} is damaged. Run this again.' 'Inkling {0}\uc758 \ud30c\uc77c \ubaa9\ub85d\uc774 \uae68\uc838 \uc788\uc2b5\ub2c8\ub2e4. \ub2e4\uc2dc \uc2e4\ud589\ud558\uc138\uc694.' $v
    }
    Write-Host (Text 'Downloading Inkling {0}: small files from {1}' 'Inkling {0} \ubc1b\ub294 \uc911: \uc791\uc740 \ud30c\uc77c\ub4e4, {1}' $v $base)
    foreach ($line in $lines) {
      $path = $line.Substring(66)
      $file = Join-Path $folder $path
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
      try { Get-File "$base/$path" $file } catch {
        Stop-Here 'Download failed: {0}. Nothing was changed; run this again.' '\ubc1b\uae30\uc5d0 \uc2e4\ud328\ud588\uc2b5\ub2c8\ub2e4: {0}. \ubc14\ub010 \uac83\uc740 \uc5c6\uc73c\ub2c8 \ub2e4\uc2dc \uc2e4\ud589\ud558\uc138\uc694.' $path
      }
      if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() -cne $line.Substring(0, 64)) {
        Stop-Here 'This file does not match its checksum: {0}. Nothing was changed; run this again.' '\uc774 \ud30c\uc77c\uc774 \uccb4\ud06c\uc12c\uacfc \ub9de\uc9c0 \uc54a\uc2b5\ub2c8\ub2e4: {0}. \ubc14\ub010 \uac83\uc740 \uc5c6\uc73c\ub2c8 \ub2e4\uc2dc \uc2e4\ud589\ud558\uc138\uc694.' $path
      }
    }
  }

  # The program started below writes and asks on the console itself, so nothing here is captured or returned.
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    if ($Fetch) { Get-Release $Fetch $To; $script:InklingDone = $true; return }  # used by `inkling update`

    if (-not $Dir) { $Dir = $env:INKLING_DIR }
    if (-not $Dir) { $Dir = Join-Path $HOME 'inkling' }
    $Dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir)
    if (-not $Version) { $Version = $env:INKLING_RELEASE }
    $Version = "$Version".TrimStart('v')
    $go = @('setup')
    if ($Port) { $go += @('--port', $Port) }
    if ($Name) { $go += @('--name', $Name) }
    if ($Yes) { $go += '--yes' }
    if ($SkipChecks) { $go += '--skip-checks' }

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
      Stop-Here 'Docker is not installed. Get Docker Desktop from {0}, start it, and run this again.' 'Docker\uac00 \uc5c6\uc2b5\ub2c8\ub2e4. {0} \uc5d0\uc11c Docker Desktop\uc744 \uc124\uce58\ud558\uace0 \ucf20 \ub4a4 \ub2e4\uc2dc \uc2e4\ud589\ud558\uc138\uc694.' 'https://docs.docker.com/get-docker/'
    }
    $list = Join-Path $Dir 'deploy/files.sha256'
    $ready = $false
    if ((Test-Path -LiteralPath (Join-Path $Dir '.git')) -and (Test-Path -LiteralPath (Join-Path $Dir 'compose.yaml'))) {
      Stop-Here '{0} is an Inkling from Git. Nothing was changed. Update it as before (git pull), or give another folder with -Dir.' '{0} \uc5d0\ub294 Git\uc73c\ub85c \ubc1b\uc740 Inkling\uc774 \uc788\uc2b5\ub2c8\ub2e4. \uc544\ubb34\uac83\ub3c4 \ubc14\uafb8\uc9c0 \uc54a\uc558\uc2b5\ub2c8\ub2e4. \uc4f0\ub358 \ubc29\ubc95\ub300\ub85c \uc5c5\ub370\uc774\ud2b8\ud558\uac70\ub098(git pull), -Dir\ub85c \ub2e4\ub978 \ud3f4\ub354\ub97c \uc815\ud558\uc138\uc694.' $Dir
    } elseif (Test-Path -LiteralPath $list) {
      $ready = Test-Path -LiteralPath (Join-Path $Dir '.env')
    } elseif ((Test-Path -LiteralPath $Dir) -and @(Get-ChildItem -LiteralPath $Dir -Force | Where-Object { $_.Name -ne '.download' }).Count) {
      Stop-Here '{0} already exists and holds something else. Nothing was changed. Give another folder with -Dir.' '{0} \uc774(\uac00) \uc774\ubbf8 \uc788\uace0 \ub2e4\ub978 \uac83\uc774 \ub4e4\uc5b4 \uc788\uc2b5\ub2c8\ub2e4. \uc544\ubb34\uac83\ub3c4 \ubc14\uafb8\uc9c0 \uc54a\uc558\uc2b5\ub2c8\ub2e4. -Dir\ub85c \ub2e4\ub978 \ud3f4\ub354\ub97c \uc815\ud558\uc138\uc694.' $Dir
    }

    if (-not $ready) {
      if (-not $Version) {
        try {
          $r = (Invoke-WebRequest -UseBasicParsing -Method Head -Uri "$repo/releases/latest" -TimeoutSec 30).BaseResponse
          if ($r.ResponseUri) { $at = $r.ResponseUri.AbsoluteUri } else { $at = $r.RequestMessage.RequestUri.AbsoluteUri }
          $Version = $at -replace '^.*/tag/v', ''
        } catch { $Version = '' }
        if (-not $Version) { Stop-Here 'Cannot reach {0} to look up the newest release. Check the internet connection.' '\ucd5c\uc2e0 \ubc84\uc804\uc744 \ud655\uc778\ud558\ub7ec {0} \uc5d0 \uc5f0\uacb0\ud558\uc9c0 \ubabb\ud588\uc2b5\ub2c8\ub2e4. \uc778\ud130\ub137 \uc5f0\uacb0\uc744 \ud655\uc778\ud558\uc138\uc694.' $repo }
      }
      if ($Version -notmatch '^\d+\.\d+\.\d+$') { Stop-Here 'Not a release: {0} (for example 0.45.0).' '\ubc84\uc804 \ubaa8\uc591\uc774 \uc544\ub2d9\ub2c8\ub2e4: {0} (\uc608: 0.45.0).' $Version }
      $new = Join-Path $Dir '.download'
      Get-Release $Version $new
      # The list goes first: a folder with it is known as ours if this stops half-way.
      New-Item -ItemType Directory -Force -Path (Join-Path $Dir 'deploy') | Out-Null
      Copy-Item -LiteralPath (Join-Path $new 'deploy/files.sha256') -Destination $list -Force
      foreach ($line in [IO.File]::ReadAllLines($list)) {
        $file = Join-Path $Dir $line.Substring(66)
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
        Copy-Item -LiteralPath (Join-Path $new $line.Substring(66)) -Destination $file -Force
      }
      Remove-Item -LiteralPath $new -Recurse -Force
      [IO.File]::WriteAllText((Join-Path $Dir 'inkling.cmd'), "@powershell -NoProfile -ExecutionPolicy Bypass -File ""%~dp0deploy\inkling.ps1"" %*`r`n")
      $go += @('--release', $Version)
    }
    $env:INKLING_LANG = $Lang
    & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Dir 'deploy/inkling.ps1') @go
    $script:InklingDone = $LASTEXITCODE -eq 0
  } catch {
    Write-Host $_.Exception.Message
  }
}

# `exit` would close the window when this comes through iex, so only a script file ends with a code.
$InklingDone = $false
Install-Inkling
if ($PSCommandPath) { if ($InklingDone) { exit 0 } else { exit 1 } }
