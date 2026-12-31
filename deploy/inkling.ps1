# Looks after an Inkling on Windows with Docker Desktop alone; inkling.cmd in the install folder calls it. The same
# commands, .env and --json as deploy/inkling.sh (docs/adr/3201-*, 3202-*), which is the full version. Not here: a server with
# a domain (use Linux) and putting a backup back (deploy/restore.sh needs bash: WSL or Git Bash).
# For Windows PowerShell 5.1 and later. The file starts with a UTF-8 mark because 5.1 needs it for the Korean text.
$ErrorActionPreference = 'Continue'   # docker writes its progress to stderr, which must not count as an error
$ProgressPreference = 'SilentlyContinue'
$Repo = 'https://github.com/PROVE1352/inkling'
$Docs = 'https://prove1352.github.io/inkling/docs'
$Marker = '# made by the Inkling installer'
$MinMemory = 850MB
$CalledFrom = (Get-Location).Path
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

if ($env:INKLING_LANG -eq 'ko' -or $env:INKLING_LANG -eq 'en') { $Ui = $env:INKLING_LANG } elseif ((Get-UICulture).Name -like 'ko*') { $Ui = 'ko' } else { $Ui = 'en' }
$Me = Join-Path $Root 'inkling.cmd'
if ($Me -match '[^A-Za-z0-9_.:\\/-]') { $Me = "& '$Me'" }

# --- messages and questions ----------------------------------------------------------------------------------
function T([string]$en, [string]$ko) { if ($Ui -eq 'ko') { $ko } else { $en } }
function Say([string]$en, [string]$ko) { Write-Host (T $en $ko) }
function Die([string]$en, [string]$ko) { Write-Host (T $en $ko); throw 'inkling-stop' }
function Test-Terminal { -not $script:Yes -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected }
function Confirm-It([string]$en, [string]$ko) { (Read-Host ((T $en $ko) + ' [y/N]')) -match '^[yY]' }

# --- .env ----------------------------------------------------------------------------------------------------
function Get-Setting([string]$key) {
  if (-not (Test-Path -LiteralPath .env)) { return '' }
  $v = ''
  foreach ($l in [IO.File]::ReadAllLines((Join-Path $Root '.env'))) { if ($l -match "^\s*$key\s*=\s*[""']?([^""'#]*)") { $v = $Matches[1].Trim() } }
  $v
}
function Write-Env([string[]]$lines) { # UTF-8 without a mark, or docker compose stumbles over the first line
  $new = Join-Path $Root '.env.new'; $text = ($lines -join "`n") + "`n"
  # .env holds the only copy of the passwords: it is replaced only by a file that was read back and is complete.
  try {
    [IO.File]::WriteAllText($new, $text, (New-Object Text.UTF8Encoding $false))
    if ([IO.File]::ReadAllText($new) -cne $text) { throw 'incomplete' }
    Move-Item -LiteralPath $new -Destination (Join-Path $Root '.env') -Force -ErrorAction Stop
  } catch {
    Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue
    Die "Could not write $Root\.env (is the disk full?). It is as it was." "$Root\.env 을(를) 쓰지 못했습니다(디스크가 가득 찼나요?). 파일은 그대로입니다."
  }
}
function Set-Settings($new) { # an ordered table: all of them or none
  $done = @{}
  $out = @(foreach ($l in [IO.File]::ReadAllLines((Join-Path $Root '.env'))) {
    $k = ($l -split '=', 2)[0]
    if ($l.Contains('=') -and $new.Contains($k)) { if (-not $done[$k]) { "$k=$($new[$k])"; $done[$k] = $true } } else { $l }
  })
  foreach ($k in $new.Keys) { if (-not $done[$k]) { $out += "$k=$($new[$k])" } }
  Write-Env $out
}
# A variable set in this window would win over .env in docker compose.
function Clear-ShellSettings {
  $keys = @('COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'COMPOSE_PROFILES', 'COMPOSE_PATH_SEPARATOR', 'COMPOSE_ENV_FILES', 'NODE_OPTIONS')
  foreach ($f in '.env', '.env.example') {
    if (Test-Path -LiteralPath $f) { foreach ($l in [IO.File]::ReadAllLines((Join-Path $Root $f))) { if ($l -cmatch '^(# )?([A-Z][A-Z0-9_]*)=') { $keys += $Matches[2] } } }
  }
  foreach ($k in ($keys | Sort-Object -Unique)) { if ($k -notmatch '^(PATH|HOME|DOCKER_.*|INKLING_LANG)$') { Remove-Item -LiteralPath "Env:$k" -ErrorAction SilentlyContinue } }
}
function Get-Random-Bytes([int]$n) { $b = New-Object byte[] $n; $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); $r.Dispose(); $b }
function New-Hex([int]$n) { -join (Get-Random-Bytes $n | ForEach-Object { $_.ToString('x2') }) }
function New-Passphrase { # 7 groups of 4 from 31 letters and digits that do not look alike (about 138 bits)
  $a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; $s = ''
  while ($s.Length -lt 28) { foreach ($b in (Get-Random-Bytes 64)) { if ($b -lt 248 -and $s.Length -lt 28) { $s += $a[$b % 31] } } }
  ($s -replace '(.{4})(?!$)', '$1-')
}

# --- docker --------------------------------------------------------------------------------------------------
function Test-Run([scriptblock]$what) { & $what 2>&1 | Out-Null; $LASTEXITCODE -eq 0 }
function Get-Out([scriptblock]$what) { (@(& $what 2>$null) -join "`n").Trim() }
function Get-App([string]$path) { Get-Out { docker compose exec -T app wget -qO- -T 5 "http://127.0.0.1:3000$path" } }
function Test-App { Test-Run { docker compose exec -T app wget -qO- -T 5 http://127.0.0.1:3000/api/health/ready } }
function Get-DockerProblem {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    return @((T 'Docker is not installed' 'Docker가 없습니다'), (T 'Get Docker Desktop from https://docs.docker.com/get-docker/ and start it.' 'https://docs.docker.com/get-docker/ 에서 Docker Desktop을 설치하고 켜세요.'))
  }
  if (-not (Test-Run { docker info })) {
    return @((T 'Docker is not running' 'Docker가 꺼져 있습니다'), (T 'Open Docker Desktop and wait until it says it is running.' 'Docker Desktop을 열고 켜질 때까지 기다리세요.'))
  }
  $v = Get-Out { docker compose version --short }
  if (-not ($v -match '^v?(\d+)\.(\d+)') -or [int]$Matches[1] -lt 2 -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -lt 24)) {
    return @((T 'Docker Compose 2.24 or newer is needed' 'Docker Compose 2.24 이상이 필요합니다'), (T 'Update Docker Desktop.' 'Docker Desktop을 업데이트하세요.'))
  }
}
function Assert-Docker { $p = Get-DockerProblem; if ($p) { Die "$($p[0]). $($p[1])" "$($p[0]). $($p[1])" } }
function Test-Installed { (Test-Path -LiteralPath .env) -and -not (Test-Path -LiteralPath .git) -and [IO.File]::ReadAllText((Join-Path $Root '.env')).Contains($Marker) }
function Assert-Installed {
  if (Test-Path -LiteralPath .git) { Die "This Inkling came with Git, so this command leaves it alone. See $Docs/OPERATIONS.html, Upgrades." "이 Inkling은 Git으로 받은 것이라 이 명령은 건드리지 않습니다. $Docs/OPERATIONS.ko.html 의 업그레이드 부분을 보세요." }
  if (-not (Test-Installed)) { Die 'Inkling is not set up here yet. Run the install line again.' '여기에는 아직 설치가 끝나지 않았습니다. 설치 명령을 다시 실행하세요.' }
}
function Get-Mode {
  $f = Get-Setting 'COMPOSE_FILE'
  if ($f -like '*compose.tunnel.yaml*') { 'tunnel' } elseif ($f -like '*compose.caddy.yaml*') { 'server' } elseif ($f -like '*compose.local.yaml*') { 'local' } else { 'other' }
}
function Get-LocalUrl { 'http://localhost:' + ((Get-Setting 'INKLING_PORT') -split ':')[-1] }
function Get-Address { $u = Get-Setting 'PUBLIC_URL'; if ($u) { $u } else { 'http://localhost:3000' } }
function Test-Port([int]$p) { @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $p }).Count -gt 0 }
function Start-Up([string[]]$more) { docker compose up -d --no-build @more; $script:Started = $LASTEXITCODE -eq 0 }
function Test-NoAccount { (Get-App '/api/auth/mode').Contains('"setupPending":true') }
function Test-Account { (Get-App '/api/auth/mode').Contains('"setupPending":false') }   # an app that does not answer is neither
# The newest link that the server printed itself, with this server's address. The log also holds addresses that strangers asked for.
function Get-SetupLink {
  $line = '(?m)^\[inkling\]   (' + [regex]::Escape((Get-Address).TrimEnd('/')) + '/setup\?code=[A-Z0-9-]+)\r?$'
  $m = [regex]::Matches((Get-Out { docker compose logs --no-log-prefix app }), $line)
  if ($m.Count) { $m[$m.Count - 1].Groups[1].Value } else { '' }
}
function Get-Poll([int]$s) { if ($env:INKLING_POLL) { [double]$env:INKLING_POLL } else { $s } }
function Get-Wait([int]$s) { if ($env:INKLING_WAIT) { [int]$env:INKLING_WAIT } else { $s } }

# Waits until the app answers and reaches its database: 'ok', 'stops' (it keeps stopping) or 'slow'.
function Wait-Ready {
  Say 'Starting; this can take a minute.' '켜는 중입니다. 1분쯤 걸릴 수 있습니다.'
  $end = (Get-Date).AddSeconds((Get-Wait 300)); $first = $null
  while ($true) {
    if (Test-App) { return 'ok' }
    $id = (Get-Out { docker compose ps -aq app }) -split "`n" | Select-Object -First 1
    if ($id) {
      $s = (Get-Out { docker inspect -f '{{.RestartCount}} {{.State.Status}}' $id }) -split ' '
      if ($s.Count -ge 2) {
        if ($null -eq $first) { $first = [int]$s[0] }
        if ($s[1] -eq 'exited' -or $s[1] -eq 'dead' -or [int]$s[0] - $first -ge 3) { return 'stops' }
      }
    }
    if ((Get-Date) -ge $end) { return 'slow' }
    Start-Sleep -Milliseconds ([int](1000 * (Get-Poll 2)))
  }
}
function Start-AndWait {
  Start-Up @()
  if (-not $script:Started) { Die "Docker could not start Inkling (the reason is above). Look for problems with: $Me doctor" "Docker가 Inkling을 켜지 못했습니다(이유는 위에 있습니다). 문제 찾기: $Me doctor" }
  switch (Wait-Ready) {
    'stops' { docker compose logs --tail 20 app; Die "Inkling stops while starting; the end of its log is above. Look for problems with: $Me doctor" "Inkling이 켜지다가 멈춥니다. 기록의 끝부분이 위에 있습니다. 문제 찾기: $Me doctor" }
    'slow' { Die "Inkling is still starting. Look again in a few minutes: $Me status    Its log: $Me logs" "아직 켜지는 중입니다. 몇 분 뒤에 다시 보세요: $Me status    기록 보기: $Me logs" }
  }
}
function Get-Images([string[]]$more) {
  docker compose pull --policy missing @more
  if ($LASTEXITCODE -ne 0) {
    Die "The download did not finish (the reason is above). Nothing was started. If it says the image is not found, the release is minutes old: try again later. Then: $Me start" `
      "다 받지 못했습니다(이유는 위에 있습니다). 아무것도 켜지 않았습니다. 이미지를 찾을 수 없다고 나오면 방금 나온 버전이니 조금 뒤에 다시 하세요. 이어서 하기: $Me start"
  }
}

# --- setup ---------------------------------------------------------------------------------------------------
function Get-TimeZoneName {
  $id = [TimeZoneInfo]::Local.Id
  if ($id -like '*/*') { return $id }
  $names = @{ 'Korea Standard Time' = 'Asia/Seoul'; 'Tokyo Standard Time' = 'Asia/Tokyo'; 'China Standard Time' = 'Asia/Shanghai'; 'Taipei Standard Time' = 'Asia/Taipei'
    'Singapore Standard Time' = 'Asia/Singapore'; 'SE Asia Standard Time' = 'Asia/Bangkok'; 'India Standard Time' = 'Asia/Kolkata'; 'AUS Eastern Standard Time' = 'Australia/Sydney'
    'GMT Standard Time' = 'Europe/London'; 'W. Europe Standard Time' = 'Europe/Berlin'; 'Romance Standard Time' = 'Europe/Paris'; 'Central European Standard Time' = 'Europe/Warsaw'
    'Eastern Standard Time' = 'America/New_York'; 'Central Standard Time' = 'America/Chicago'; 'Mountain Standard Time' = 'America/Denver'; 'Pacific Standard Time' = 'America/Los_Angeles' }
  if ($names.ContainsKey($id)) { $names[$id] } else { 'UTC' }
}
function Test-OtherInstalls([string]$project, [bool]$named) {
  $all = @((Get-Out { docker volume ls -q }) -split "`n" | Where-Object { $_ -match '_(inkling|nodian)-db$' })
  $v = @($all | Where-Object { $_ -match "^$([regex]::Escape($project))_(inkling|nodian)-db`$" })
  if (-not $v.Count -and -not $named) { $v = $all }
  if (-not $v.Count) { return }
  Say "There is already an Inkling on this machine: Docker volume $($v[0])." "이 컴퓨터에 이미 Inkling이 있습니다: Docker 볼륨 $($v[0])."
  Say "Nothing was started and nothing was changed, so its notes are safe. Look after it from its own folder; if that is gone, put your copy of its .env into $Root and run the install line again." `
    "아무것도 켜거나 바꾸지 않았으니 그 노트는 그대로입니다. 그 폴더에서 관리하세요. 폴더가 없어졌다면 보관해 둔 .env를 $Root 에 넣고 설치 명령을 다시 실행하세요."
  Die 'For a second, separate one set INKLING_NAME=inkling2 and INKLING_DIR to another folder.' '따로 하나 더 설치하려면 INKLING_NAME=inkling2와 다른 폴더를 가리키는 INKLING_DIR을 정하세요.'
}
# Something else that runs under our project name: compose would take its containers for ours and replace them.
function Test-NameFree([string]$project) {
  $label = "label=com.docker.compose.project=$project"
  if ((Get-Out { docker ps -aq --filter $label }) -or (Get-Out { docker volume ls -q --filter $label })) {
    Die "Docker already has containers or volumes of something else called ""$project"". Nothing was started. Give this one another name: set INKLING_NAME=${project}2 (or -Name ${project}2)." "Docker에 이미 ""$project""(이)라는 이름을 쓰는 다른 것의 컨테이너나 볼륨이 있습니다. 아무것도 켜지 않았습니다. 다른 이름을 정하세요: INKLING_NAME=${project}2 (또는 -Name ${project}2)."
  }
}
function Show-Summary([bool]$brief) { # brief: the tunnel comes next and tells the rest itself
  $url = Get-Address; $link = ''
  if (Test-NoAccount) { $link = Get-SetupLink }
  $v = Get-Setting 'INKLING_VERSION'
  Write-Host ''
  Say "Inkling $v is running: $url" "Inkling $v 이(가) 켜졌습니다: $url"
  if (-not $brief) { Write-Host ''; Show-NextSteps $url $link }
  $pass = Get-Setting 'BACKUP_PASSPHRASE'
  if ($link -and $pass) {
    Write-Host ''
    Say "Backup passphrase: $pass" "백업 암호: $pass"
    Say "Write it down somewhere else. Without it nobody can open the backups. It is also in $Root\.env." "다른 곳에도 적어 두세요. 잃어버리면 백업을 열 수 없습니다. $Root\.env 에도 있습니다."
  }
  if (-not $brief) { Write-Host ''; Say "Update, back up, stop: $Me" "업데이트, 백업, 끄기: $Me" }
}
function Show-NextSteps([string]$url, [string]$link) {
  if ($link) { Say '1. Create your account. This link works once:' '1. 계정을 만드세요. 한 번만 쓸 수 있는 링크입니다:'; Write-Host "   $link" }
  else { Say "1. Open $url and sign in." "1. $url 을(를) 열고 로그인하세요." }
  if ($url -like 'https://*') {
    Say '2. Connect an AI, for example Claude Code, then sign in with /mcp:' '2. AI를 연결하세요. 예를 들어 Claude Code에서는 이 명령 다음에 /mcp로 로그인합니다:'
    Write-Host "   claude mcp add --transport http inkling $url/mcp"
  } else {
    Say "2. Connect an AI: make a token at $url/settings/connections, then for example" "2. AI를 연결하세요. $url/settings/connections 에서 토큰을 만들고, 예를 들면"
    Write-Host "   claude mcp add --transport http inkling $url/mcp --header ""Authorization: Bearer <token>"""
  }
}
function Invoke-Setup([string[]]$a) {
  $port = $script:OptPort; $project = $env:INKLING_NAME; $release = ''; $skip = $false; $named = $false
  for ($i = 0; $i -lt $a.Count; $i++) {
    switch ($a[$i]) {
      '--port' { $port = $a[++$i] }
      '--name' { $project = $a[++$i] }
      '--release' { $release = $a[++$i] }
      '--skip-checks' { $skip = $true }
      default { Die "Unknown option: $($a[$i])" "모르는 옵션입니다: $($a[$i])" }
    }
  }
  Assert-Docker
  if (Test-Path -LiteralPath .git) { Assert-Installed }
  if (Test-Path -LiteralPath .env) {
    if (-not (Test-Installed)) { Die "$Root\.env was not made by the installer; it is left alone." "$Root\.env 은(는) 설치 스크립트가 만든 것이 아니라서 그대로 두었습니다." }
    Say "Inkling is already installed in $Root. Settings and notes stay as they are; starting it." "Inkling이 이미 $Root 에 있습니다. 설정과 노트는 그대로 두고 켭니다."
    $given = @()
    if ($port -and (Get-LocalUrl) -ne "http://localhost:$port") { $given += "port $port" }
    if ($project -and $project -ne (Get-Setting 'COMPOSE_PROJECT_NAME')) { $given += "name $project" }
    if ($given.Count) { Say "These options are for a new install and were not used: $($given -join ', ')" "새로 설치할 때 쓰는 옵션이라 쓰지 않았습니다: $($given -join ', ')" }
    Get-Images @(); Start-AndWait; Show-Summary; return
  }
  if (-not $release) { Die 'Run the install line again.' '설치 명령을 다시 실행하세요.' }
  if ($project) { $named = $true } else { $project = 'inkling' }
  if ($project -cnotmatch '^[a-z0-9][a-z0-9_-]*$') { Die 'The name takes small letters, digits, - and _.' '이름에는 영어 소문자, 숫자, -, _만 쓸 수 있습니다.' }
  Test-OtherInstalls $project $named
  Test-NameFree $project

  $tunnel = $false
  if (Test-Terminal) {
    Write-Host ''
    Say 'Where should Inkling run?' 'Inkling을 어디에 켤까요?'
    Say '  1) On this computer, only for me (just press Enter)' '  1) 이 컴퓨터에서 나만 쓰기 (그냥 Enter)'
    Say '  2) On this computer, with an address others can open (no domain; needs a Tailscale account)' '  2) 이 컴퓨터에 켜고 밖에서도 접속하기 (도메인 없이, Tailscale 계정 필요)'
    do { $r = Read-Host (T '1 or 2 [1]' '1, 2 중 하나 [1]') } until ($r -match '^\s*[12]?\s*$')
    $tunnel = $r.Trim() -eq '2'
  } elseif (-not $script:Yes) { Die 'There is no terminal to ask on. Add -Yes (this computer only).' '질문할 터미널이 없습니다. -Yes를 붙이세요(이 컴퓨터에서만).' }

  $problems = @()
  $mem = Get-Out { docker info --format '{{.MemTotal}}' }
  if ($mem -match '^\d+$' -and [long]$mem -lt $MinMemory) {
    $mb = [int]([long]$mem / 1MB)
    $problems += T "Docker has $mb MB of memory and Inkling needs 1 GB. Raise it in Docker Desktop: Settings > Resources (or in .wslconfig)." "Docker가 쓸 수 있는 메모리가 $mb MB인데 1 GB가 필요합니다. Docker Desktop의 Settings > Resources(또는 .wslconfig)에서 늘리세요."
  }
  $free = Get-FreeMb
  if ($null -ne $free -and $free -lt 3072) { $problems += T "Only $free MB of disk are free and Inkling needs 3 GB. Delete something and run this again." "디스크가 $free MB만 남았는데 3 GB가 필요합니다. 비운 뒤 다시 실행하세요." }
  if ($port) {
    if ($port -notmatch '^\d{1,5}$') { Die 'The port has to be a number.' '포트에는 숫자를 쓰세요.' }
    if (Test-Port $port) { $problems += T "Port $port is taken. Choose another or leave it out." "포트 $port 을(를) 이미 쓰고 있습니다. 다른 번호를 정하거나 빼세요." }
  } else {
    foreach ($p in 3000, 3987, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010) { if (-not (Test-Port $p)) { $port = $p; break } }
    if (-not $port) { Die 'No free port among 3000-3010. Set INKLING_PORT.' '3000-3010 중에 빈 포트가 없습니다. INKLING_PORT로 정하세요.' }
  }
  foreach ($p in $problems) { Write-Host ((T 'Problem: ' '문제: ') + $p) }
  if ($problems.Count -and -not $skip) {
    if (-not (Test-Terminal) -or -not (Confirm-It 'Go on anyway?' '그래도 계속할까요?')) { Die 'Stopped. Nothing was started.' '멈췄습니다. 아무것도 켜지 않았습니다.' }
  }

  Write-Env @("$Marker. All settings: .env.example. Change something, then: inkling start"
    '# It holds the passwords and keys of this server. Keep a copy somewhere safe and show it to nobody.'
    "COMPOSE_PROJECT_NAME=$project"
    'COMPOSE_FILE=compose.yaml:compose.local.yaml'
    'COMPOSE_PATH_SEPARATOR=:'
    'COMPOSE_PROFILES=backup'
    '# Name of the volumes and the database. Never change it: Inkling would start empty.'
    'INKLING_DATA_NAME=inkling'
    '# Moved forward by inkling update'
    "INKLING_VERSION=$release"
    "INKLING_PORT=127.0.0.1:$port"
    "PUBLIC_URL=http://localhost:$port"
    'DOMAIN='
    'COOKIE_SECURE=0'
    "POSTGRES_PASSWORD=$(New-Hex 24)"
    "APP_SECRET_KEY=$(New-Hex 32)"
    'BACKUP_ENABLED=1'
    '# Without it nobody can open the backups.'
    "BACKUP_PASSPHRASE=$(New-Passphrase)"
    "DEFAULT_LOCALE=$Ui"
    "TZ=$(Get-TimeZoneName)"
    'TUNNEL_NAME=inkling'
    'TS_AUTHKEY=')
  Clear-ShellSettings
  Say 'Downloading Inkling and its database; the first time takes some minutes.' 'Inkling과 데이터베이스를 받는 중입니다. 처음에는 몇 분 걸립니다.'
  Get-Images @()
  Start-AndWait
  Show-Summary $tunnel
  if ($tunnel) { Write-Host ''; Invoke-Tunnel @('on') }
}
function Get-FreeMb {
  if ($Root -notmatch '^[A-Za-z]:') { return $null }
  try { [int]((New-Object IO.DriveInfo $Root.Substring(0, 1)).AvailableFreeSpace / 1MB) } catch { $null }
}

# --- state: the same ids as deploy/inkling.sh (docs/adr/3202-*) -------------------------------------------------
function Add-Item([string]$id, [string]$state, [string]$text, [string]$fix, [string]$command) {
  if ($state -eq 'fail') { $script:Failed = $true }
  if ($state -ne 'ok') { $script:Worries++ }
  $n = @{}; foreach ($p in @('fix', $fix), @('command', $command)) { if ($p[1]) { $n[$p[0]] = $p[1] } else { $n[$p[0]] = $null } }
  $script:Items += [pscustomobject][ordered]@{ id = $id; state = $state; message = $text; fix = $n.fix; command = $n.command }
}
function Get-Newest {
  if (-not $script:Newest) {
    try {
      $r = (Invoke-WebRequest -UseBasicParsing -Method Head -Uri "$Repo/releases/latest" -TimeoutSec 8).BaseResponse
      if ($r.ResponseUri) { $at = $r.ResponseUri.AbsoluteUri } else { $at = $r.RequestMessage.RequestUri.AbsoluteUri }
      $script:Newest = $at -replace '^.*/tag/v', ''
    } catch { }
    if ($script:Newest -notmatch '^\d+\.\d+\.\d+$') { $script:Newest = 'unknown' }
  }
  $script:Newest
}
function Test-Newer([string]$a, [string]$b) { $a -match '^\d+\.\d+\.\d+$' -and $b -match '^\d+\.\d+\.\d+$' -and [version]$a -gt [version]$b }
function Get-Current {
  $v = Get-Setting 'INKLING_VERSION'
  if ($v -notmatch '^\d+\.\d+\.\d+$') { if ((Get-App '/api/version') -match '"version":"([^"]*)"') { $v = $Matches[1] } else { $v = '?' } }
  $v
}
function Read-Backup { # $null when its service is off
  if (-not (Get-Out { docker compose ps -q backup })) { return $null }
  $b = [pscustomobject]@{ At = ''; Hours = 0; Fail = '' }
  $json = Get-Out { docker compose exec -T backup cat /backups/status.json }
  if ($json) {
    try { $s = $json | ConvertFrom-Json } catch { return $b }
    $iso = { param($x) if ($x -is [datetime]) { $x.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } else { "$x" } }
    if ($s.lastSuccess) { $b.At = & $iso $s.lastSuccess.at }
    if ($b.At) { $b.Hours = [int][Math]::Floor(((Get-Date).ToUniversalTime() - ([datetimeoffset]$b.At).UtcDateTime).TotalHours) }
    if ($s.lastFailure -and [string]::CompareOrdinal((& $iso $s.lastFailure.at), $b.At) -gt 0) { $b.Fail = "$($s.lastFailure.message)" }
  }
  $b
}
function Get-Ago([int]$h) { if ($h -lt 48) { T "$h hours ago" "$($h)시간 전" } else { $d = [int][Math]::Floor($h / 24); T "$d days ago" "$($d)일 전" } }
function Get-Facts([bool]$all) {
  $p = Get-DockerProblem
  if ($p) { Add-Item docker fail $p[0] $p[1]; return }
  Add-Item docker ok (T 'Docker is running' 'Docker가 켜져 있습니다')
  $now = Get-Current; $mode = Get-Mode; $url = Get-Address
  if ($all) {
    $missing = @('POSTGRES_PASSWORD', 'INKLING_DATA_NAME', 'APP_SECRET_KEY', 'PUBLIC_URL' | Where-Object { -not (Get-Setting $_) })
    if (-not (Test-Path -LiteralPath .env)) { Add-Item settings fail (T "There is no .env in $Root" "$Root 에 .env가 없습니다") (T 'Put your copy of it back' '보관해 둔 사본을 되돌려 놓으세요') }
    elseif ($missing.Count) { Add-Item settings fail (T "Missing in .env: $missing" ".env에 빠진 것: $missing") (T 'Fill them in; what they mean is in .env.example' '채우세요. 뜻은 .env.example에 있습니다') }
    else { Add-Item settings ok (T 'Settings are complete' '설정이 다 있습니다') }
  }
  Add-Item version ok "Inkling $now"
  $new = Get-Newest
  if ($new -eq 'unknown') { Add-Item update warn (T 'Could not look up the newest release' '최신 버전을 확인하지 못했습니다') }
  elseif (Test-Newer $new $now) { Add-Item update warn (T "Inkling $new is out: $Repo/releases/tag/v$new" "Inkling $new 이(가) 나왔습니다: $Repo/releases/tag/v$new") (T "Update: $Me update" "업데이트: $Me update") "$Me update" }
  else { Add-Item update ok (T 'This is the newest release' '최신 버전입니다') }
  $up = Test-App
  if ($up) { Add-Item app ok (T 'Inkling is running' 'Inkling이 켜져 있습니다') }
  elseif (Get-Out { docker compose ps -q app }) { Add-Item app fail (T 'Inkling is started but does not answer' 'Inkling이 켜졌지만 답하지 않습니다') (T "See why: $Me logs" "이유 보기: $Me logs") "$Me logs" }
  else { Add-Item app fail (T 'Inkling is stopped' 'Inkling이 꺼져 있습니다') (T "Start it: $Me start" "켜기: $Me start") "$Me start" }
  if ($all -and $up) {
    if (Test-NoAccount) { $l = Get-SetupLink; Add-Item account warn (T 'There is no account yet' '아직 계정이 없습니다') (T "Open this link and create it: $l" "이 링크를 열어 만드세요: $l") }
    else { Add-Item account ok (T 'There is an administrator account' '관리자 계정이 있습니다') }
  }
  Add-Item address ok $(if ($mode -eq 'local') { T "$url (this computer only)" "$url (이 컴퓨터에서만)" } elseif ($mode -eq 'tunnel') { T "$url (tunnel)" "$url (터널)" } else { $url })
  if ($all -and $mode -eq 'local') {
    $port = ((Get-Setting 'INKLING_PORT') -split ':')[-1]
    if (-not (Get-Out { docker compose ps -q app }) -and (Test-Port $port)) { Add-Item ports fail (T "Port $port is taken by another program" "포트 $port 을(를) 다른 프로그램이 쓰고 있습니다") (T "Find it and stop it: Get-NetTCPConnection -State Listen -LocalPort $port" "찾아서 끄세요: Get-NetTCPConnection -State Listen -LocalPort $port") "Get-NetTCPConnection -State Listen -LocalPort $port" }
    else { Add-Item ports ok (T "Ports are fine: $port" "포트에 문제가 없습니다: $port") }
  }
  if ($all -and $mode -eq 'tunnel') {
    if (Test-Public $url) { Add-Item certificate ok (T "$url answers and its certificate is good" "$url 이(가) 답하고 인증서도 정상입니다") }
    else { Add-Item certificate fail (T "$url does not answer from this machine" "이 컴퓨터에서 $url 이(가) 열리지 않습니다") (T 'Try it from a phone without Wi-Fi' '와이파이를 끈 휴대폰으로 열어 보세요') }
    if (Test-TunnelReady) { Add-Item tunnel ok (T 'The tunnel is open' '터널이 열려 있습니다') }
    else { $why = Get-TunnelReason; Add-Item tunnel fail ((T 'The tunnel is not open' '터널이 열리지 않았습니다') + $(if ($why) { ": $why" })) (T "Try again: $Me tunnel on    Its log: $Me logs tunnel" "다시 열기: $Me tunnel on    기록: $Me logs tunnel") "$Me tunnel on" }
  }
  $b = Read-Backup; $f = T "Back up now: $Me backup" "지금 백업: $Me backup"
  if ((Get-Setting 'BACKUP_ENABLED') -eq '0') { Add-Item backup warn (T 'Nightly backups are off' '매일 하는 백업이 꺼져 있습니다') (T "Set BACKUP_ENABLED=1 in $Root\.env, then: $Me start" "$Root\.env 에서 BACKUP_ENABLED=1로 바꾸고: $Me start") "$Me start" }
  elseif (-not $b) { Add-Item backup fail (T 'The backup service is not running' '백업 서비스가 꺼져 있습니다') (T "Start it: $Me start" "켜기: $Me start") "$Me start" }
  elseif ($b.Fail) { Add-Item backup fail (T "The last backup failed: $($b.Fail)" "마지막 백업이 실패했습니다: $($b.Fail)") (T "See why: $Me logs backup" "이유 보기: $Me logs backup") "$Me logs backup" }
  elseif (-not $b.At) { Add-Item backup warn (T 'No backup yet; the first one runs tonight' '아직 백업이 없습니다. 첫 백업은 오늘 밤에 합니다') $f "$Me backup" }
  elseif ($b.Hours -ge 48) { Add-Item backup $(if ($b.Hours -ge 168) { 'fail' } else { 'warn' }) (T "The last backup is old: $($b.At) ($(Get-Ago $b.Hours))" "마지막 백업이 오래됐습니다: $($b.At) ($(Get-Ago $b.Hours))") $f "$Me backup" }
  else { Add-Item backup ok (T "Last backup: $($b.At) ($(Get-Ago $b.Hours))" "마지막 백업: $($b.At) ($(Get-Ago $b.Hours))") }
  if ($all) {
    if (Get-Setting 'BACKUP_PASSPHRASE') { Add-Item backup_passphrase ok (T "Backups are encrypted; the passphrase is in $Root\.env (keep a copy elsewhere)" "백업은 암호화됩니다. 암호는 $Root\.env 에 있습니다(다른 곳에도 적어 두세요)") }
    else { Add-Item backup_passphrase warn (T 'Backups are not encrypted' '백업이 암호화되지 않습니다') (T "Set BACKUP_PASSPHRASE in $Root\.env, keep a copy, then: $Me start" "$Root\.env 에 BACKUP_PASSPHRASE를 넣고 따로 적어 둔 뒤: $Me start") "$Me start" }
    $mb = Get-FreeMb; $f = T 'Delete files you do not need. Unused Docker images: docker image prune' '필요 없는 파일을 지우세요. 안 쓰는 Docker 이미지 지우기: docker image prune'
    if ($null -ne $mb) {
      if ($mb -lt 1024) { Add-Item disk fail (T "Only $mb MB of disk are free" "디스크가 $mb MB만 남았습니다") $f 'docker image prune' }
      elseif ($mb -lt 3072) { Add-Item disk warn (T "$mb MB of disk are free; an update needs 3 GB" "디스크가 $mb MB 남았습니다. 업데이트에는 3 GB가 필요합니다") $f 'docker image prune' }
      else { $gb = [int][Math]::Floor($mb / 1024); Add-Item disk ok (T "$gb GB of disk are free" "디스크가 $gb GB 남았습니다") }
    }
    $mem = Get-Out { docker info --format '{{.MemTotal}}' }
    if ($mem -match '^\d+$') {
      $m = [int]([long]$mem / 1MB)
      if ([long]$mem -lt $MinMemory) { Add-Item memory warn (T "Docker has $m MB of memory; 1 GB is needed" "Docker가 쓸 수 있는 메모리가 $m MB입니다. 1 GB가 필요합니다") (T 'Raise it in Docker Desktop: Settings > Resources' 'Docker Desktop의 Settings > Resources에서 늘리세요') }
      else { Add-Item memory ok (T "Docker has $m MB of memory" "Docker가 쓸 수 있는 메모리는 $m MB입니다") }
    }
  }
}
function Reset-Items { $script:Items = @(); $script:Failed = $false; $script:Worries = 0 }
function Write-Items([string]$command) {
  try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
  Write-Output (ConvertTo-Json -Compress -Depth 5 ([ordered]@{ schema = 1; command = $command; ok = -not $script:Failed; items = @($script:Items) }))
  $script:Code = [int]$script:Failed
}
function Invoke-Doctor([string[]]$a) {
  Reset-Items; Get-Facts $true
  if ($a -contains '--json') { Write-Items doctor; return }
  foreach ($i in $script:Items) { Write-Host ('{0,-5} {1}' -f $i.state, $i.message); if ($i.fix) { Write-Host "      $($i.fix)" } }
  Write-Host ''
  if ($script:Worries) { Say "$($script:Worries) to look at. Nothing was changed." "살펴볼 것 $($script:Worries)개. 아무것도 바꾸지 않았습니다." } else { Say 'No problems found.' '문제가 없습니다.' }
  $script:Code = [int]$script:Failed
}
function Invoke-Status([string[]]$a) {
  if ($a -contains '--json') { Reset-Items; Get-Facts $false; Write-Items status; return }
  Assert-Docker
  $now = Get-Current; $new = Get-Newest; $url = Get-Address; $line = "Inkling $now"
  if (Test-Newer $new $now) { $line += " ($(T "$new is out" "$new 나옴"))" } elseif ($new -ne 'unknown') { $line += " ($(T 'newest' '최신'))" }
  Write-Host $line
  $script:Up = Test-App
  if ($script:Up) { Say "Address: $url" "주소: $url" }
  elseif (Get-Out { docker compose ps -q app }) { Say "Address: $url, but it does not answer; look with $Me doctor" "주소: $url, 그런데 답하지 않습니다. 확인: $Me doctor" }
  else { Say "Stopped (address when it runs: $url)" "꺼져 있습니다 (켜면 주소는 $url)" }
  $b = Read-Backup
  if (-not $b) { $s = T 'the backup service is off' '백업 서비스가 꺼져 있음' } elseif (-not $b.At) { $s = T 'none yet' '아직 없음' } else { $s = "$($b.At) ($(Get-Ago $b.Hours))" }
  if ($b -and $b.Fail) { $s += '; ' + (T 'the last try failed' '마지막 시도는 실패') }
  Say "Last backup: $s" "마지막 백업: $s"
  $script:Code = [int](-not $script:Up)
}

# --- update --------------------------------------------------------------------------------------------------
function Copy-Files([string]$from, [string]$to) {
  $list = Join-Path $from 'deploy/files.sha256'
  foreach ($l in [IO.File]::ReadAllLines($list)) {
    $src = Join-Path $from $l.Substring(66); $dst = Join-Path $to $l.Substring(66)
    if (-not (Test-Path -LiteralPath $src)) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) -ErrorAction Stop | Out-Null
    Copy-Item -LiteralPath $src -Destination "$dst.new" -Force -ErrorAction Stop
    Move-Item -LiteralPath "$dst.new" -Destination $dst -Force -ErrorAction Stop
  }
  Copy-Item -LiteralPath $list -Destination (Join-Path $to 'deploy/files.sha256') -Force -ErrorAction Stop
}
function Backup-Now {
  docker compose exec -T backup bash /scripts/backup-run.sh --kind manual
  $script:Backed = $LASTEXITCODE -eq 0
}
function Get-LatestSet { Get-Out { docker compose exec -T backup bash /scripts/restore-helper.sh latest } }
function Invoke-Update([string[]]$a) {
  $want = ''; $check = $false
  for ($i = 0; $i -lt $a.Count; $i++) {
    switch ($a[$i]) { '--check' { $check = $true } '--version' { $want = "$($a[++$i])".TrimStart('v') } default { Die "Unknown option: $($a[$i])" "모르는 옵션입니다: $($a[$i])" } }
  }
  Assert-Installed; Assert-Docker
  $now = Get-Current
  $before = Get-Previous 'version'
  if (Get-Previous 'done') { $before = '' }   # what follows is about an update that did not get to its end
  if ($before -and $before -ne $now -and -not $check -and -not (Test-App)) {
    Say "The update from $before to $now has not come up yet. If $now did work and is only stopped, start it: $Me start    Otherwise go back first:" "$before 에서 $now (으)로 올린 업데이트가 아직 켜지지 않았습니다. $now 이(가) 잘 되다가 꺼 둔 것이라면 켜세요: $Me start    아니면 먼저 되돌리세요:"
    Show-Rollback $before (Get-Previous 'set')
    throw 'inkling-stop'
  }
  if (-not $want) {
    $want = Get-Newest
    if ($want -eq 'unknown') { Die "Cannot look up the newest release at $Repo. Check the internet connection." "$Repo 에서 최신 버전을 확인하지 못했습니다. 인터넷 연결을 확인하세요." }
  }
  if ($want -notmatch '^\d+\.\d+\.\d+$') { Die "Not a release: $want" "버전 모양이 아닙니다: $want" }
  if ($want -eq $now) { Say "Inkling $now is the newest release." "Inkling $now 이(가) 최신 버전입니다."; return }
  if (-not (Test-Newer $want $now)) { Die "$want is older than $now. Inkling does not go back to an older release; the notes would have to come from a backup." "$want 은(는) $now 보다 오래된 버전입니다. 옛 버전으로는 내려가지 않습니다. 그러려면 노트를 백업에서 되돌려야 합니다." }
  Say "Installed: $now    New: $want" "지금 버전: $now    새 버전: $want"
  Say "What is new: $Repo/releases/tag/v$want" "바뀐 것: $Repo/releases/tag/v$want"
  if ($check) { return }
  $free = Get-FreeMb
  if ($null -ne $free -and $free -lt 2048) { Die 'Less than 2 GB of disk are free. Make room first; unused Docker images: docker image prune' '디스크가 2 GB도 안 남았습니다. 먼저 비우세요. 안 쓰는 Docker 이미지 지우기: docker image prune' }
  if (-not $script:Yes) {
    if (-not (Test-Terminal)) { Die 'There is no terminal to ask on. Add --yes.' '질문할 터미널이 없습니다. --yes를 붙이세요.' }
    if (-not (Confirm-It 'Back up and update now? Inkling is away for about a minute.' '백업하고 업데이트할까요? 1분쯤 접속이 끊깁니다.')) { return }
  }
  $new = Join-Path $Root '.download'; $old = Join-Path $Root '.previous'
  & (Get-Process -Id $PID).Path -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'install.ps1') -Fetch $want -To $new -Lang $Ui
  if ($LASTEXITCODE -ne 0) { throw 'inkling-stop' }
  Say "Downloading Inkling $want." "Inkling $want 을(를) 받습니다."
  $env:INKLING_VERSION = $want
  docker compose pull app; $ok = $LASTEXITCODE -eq 0
  Remove-Item Env:INKLING_VERSION
  if (-not $ok) {
    Remove-Item -LiteralPath $new -Recurse -Force
    Die "The download failed, so nothing was updated. Inkling $now is as it was. Try again later: $Me update" "받지 못해서 업데이트하지 않았습니다. Inkling $now 은(는) 그대로입니다. 나중에 다시 하세요: $Me update"
  }
  # Last before the change, so that as little as possible is written after it
  Say 'Backing up.' '백업합니다.'
  Start-Up @('backup'); $script:Backed = $false
  if ($script:Started) { Backup-Now }
  if (-not $script:Backed) {
    Remove-Item -LiteralPath $new -Recurse -Force
    Die "The backup failed, so nothing was updated. Inkling $now is as it was. See why: $Me logs backup" "백업에 실패해서 업데이트하지 않았습니다. Inkling $now 은(는) 그대로입니다. 이유 보기: $Me logs backup"
  }
  $set = Get-LatestSet
  $kept = $false
  try {
    # $before is the release we are on when an earlier update was cut off while it replaced the files: .previous has the
    # real old ones, and what lies here is a mixture that must not take their place.
    if ($before -ne $now) {
      if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction Stop }
      New-Item -ItemType Directory -Path (Join-Path $old 'deploy') -ErrorAction Stop | Out-Null
      Copy-Files $Root $old
    }
    [IO.File]::WriteAllText((Join-Path $old 'info'), "version=$now`nset=$set`n")
    $kept = $true
    Copy-Files $new $Root
    Set-Settings ([ordered]@{ INKLING_VERSION = $want })
  } catch {
    if ($_.Exception.Message -ne 'inkling-stop') { Write-Host $_.Exception.Message }
    if ($kept) { try { Copy-Files $old $Root } catch { } }
    Remove-Item -LiteralPath $new -Recurse -Force -ErrorAction SilentlyContinue
    Die "The new files could not be written (is the disk full?), so nothing was updated. Inkling $now runs as it was. Make room, then: $Me update" "새 파일을 쓰지 못해서(디스크가 가득 찼나요?) 업데이트하지 않았습니다. Inkling $now 은(는) 그대로 돌고 있습니다. 디스크를 비운 뒤: $Me update"
  }
  Remove-Item -LiteralPath $new -Recurse -Force
  Start-Up @()
  $r = 'stops'; if ($script:Started) { docker compose restart backup 2>&1 | Out-Null; $r = Wait-Ready }
  if ($r -eq 'ok') {
    [IO.File]::AppendAllText((Join-Path $old 'info'), "done=1`n")
    Say "Inkling $want is running: $(Get-Address)" "Inkling $want 이(가) 켜졌습니다: $(Get-Address)"
    Say 'Open tabs show a notice to reload.' '열려 있던 화면에는 새로 고치라는 안내가 뜹니다.'
    return
  }
  if ($r -eq 'slow') {
    Die "Inkling $want is still starting; a large database can take long. Do not stop it. Look again later: $Me status    Its log: $Me logs" "Inkling $want 이(가) 아직 켜지는 중입니다. 노트가 많으면 오래 걸립니다. 끄지 말고 나중에 다시 보세요: $Me status    기록: $Me logs"
  }
  docker compose logs --tail 20 app
  docker compose stop app 2>&1 | Out-Null
  Say "Inkling $want did not start; the end of its log is above. It is stopped. Your notes are safe in backup $set." "Inkling $want 이(가) 켜지지 않았습니다. 기록의 끝부분이 위에 있습니다. 지금은 꺼 두었고, 노트는 백업 $set 에 있습니다."
  Show-Rollback $now $set
  throw 'inkling-stop'
}
function Get-Previous([string]$key) { # version, set; done once the new release has come up
  $f = Join-Path $Root '.previous/info'
  if (Test-Path -LiteralPath $f) { [regex]::Match([IO.File]::ReadAllText($f), "(?m)^$key=(\S+)").Groups[1].Value } else { '' }
}
function Show-Rollback([string]$old, [string]$set) {
  Say "Go back to $old with that backup: open $Root in WSL (or Git Bash) and run  bash deploy/inkling.sh rollback" "그 백업으로 $old (으)로 되돌리기: WSL(또는 Git Bash)에서 $Root 폴더를 열고  bash deploy/inkling.sh rollback"
}
function Invoke-Rollback {
  Assert-Installed
  if (-not (Get-Previous 'version')) { Die 'There is no update to undo.' '되돌릴 업데이트가 없습니다.' }
  Show-Rollback (Get-Previous 'version') (Get-Previous 'set')
  $script:Code = 1
}

# --- tunnel --------------------------------------------------------------------------------------------------
function Test-Public([string]$url) { try { (Invoke-WebRequest -UseBasicParsing -Uri "$url/api/health" -TimeoutSec 10).StatusCode -eq 200 } catch { $false } }
function Test-TunnelReady { Test-Run { docker compose exec -T tunnel wget -qO- -T 3 http://127.0.0.1:9002/readyz } }
function Get-TunnelReason { $m = [regex]::Matches((Get-Out { docker compose logs --no-log-prefix tunnel-check }), '(?m)^\[tunnel\] not opened: (.*?)\r?$'); if ($m.Count) { $m[$m.Count - 1].Groups[1].Value } else { '' } }
function Get-Files([string]$remove, [string]$add) { # COMPOSE_FILE with one overlay swapped and the others left
  $f = @((Get-Setting 'COMPOSE_FILE') -split ':' | Where-Object { $_ -and $_ -ne $remove -and $_ -ne $add -and $_ -notlike '*compose.tunnel-cloudflare*' })
  ($f + $add) -join ':'
}
function Set-Local { # no --remove-orphans: that would take whatever else runs under this project's name
  if ((Get-Mode) -eq 'tunnel') { docker compose rm -sf tunnel tunnel-check 2>&1 | Out-Null }
  Set-Settings ([ordered]@{ COMPOSE_FILE = (Get-Files 'deploy/compose.tunnel.yaml' 'compose.local.yaml'); PUBLIC_URL = (Get-LocalUrl); TS_AUTHKEY = '' })
}
function Stop-Tunnel([string]$en, [string]$ko) { # back to this computer only, so that the notes stay within reach
  Set-Local
  docker compose up -d --no-build 2>&1 | Out-Null
  Die "$en Inkling is back at $(Get-LocalUrl), on this computer only. Try again: $Me tunnel on" "$ko Inkling은 다시 $(Get-LocalUrl) 에서 이 컴퓨터에서만 열립니다. 다시 하기: $Me tunnel on"
}
function Invoke-Tunnel([string[]]$a) {
  Assert-Installed; Assert-Docker
  $addr = $env:INKLING_TUNNEL_URL; $key = $script:OptAuthKey
  if ($a.Count -ge 3 -and $a[1] -eq '--address') { $addr = $a[2] } elseif ($a.Count -gt 1) { Die 'The only option is --address. The key is asked for, or taken from TS_AUTHKEY.' '옵션은 --address뿐입니다. 키는 물어보거나 TS_AUTHKEY에서 읽습니다.' }
  $what = if ($a.Count) { $a[0] } else { '' }
  if ($what -eq 'off') {
    if ((Get-Mode) -ne 'tunnel') { Say 'The tunnel is not on.' '터널이 켜져 있지 않습니다.'; return }
    Set-Local
    Start-Up @()
    if (-not $script:Started -or (Wait-Ready) -ne 'ok') { Die "Inkling does not answer yet. Look with: $Me doctor" "Inkling이 아직 답하지 않습니다. 확인: $Me doctor" }
    Say "The tunnel is closed. Inkling is at $(Get-LocalUrl), on this computer only. AI connections made through the tunnel have to be made again." "터널을 닫았습니다. Inkling은 $(Get-LocalUrl) 에서 이 컴퓨터에서만 열립니다. 터널 주소로 연결한 AI는 다시 연결해야 합니다."
    return
  }
  if ($what -ne 'on') { Die "Use: $Me tunnel on    or    $Me tunnel off" "이렇게 쓰세요: $Me tunnel on    또는    $Me tunnel off" }
  switch (Get-Mode) {
    'tunnel' { if (Test-TunnelReady) { Say "The tunnel is already open: $(Get-Address)" "터널이 이미 열려 있습니다: $(Get-Address)"; return } }
    'local' { }
    default { Die "This server already has an address: $(Get-Address)" "이 서버에는 이미 주소가 있습니다: $(Get-Address)" }
  }
  # An account first: until there is one the server waits for its administrator, and that must not happen in public.
  if (-not (Test-App)) { Start-AndWait }
  if (-not (Test-Account)) {
    Say 'First create your account, then the tunnel opens. The link:' '먼저 계정을 만들어야 터널이 열립니다. 링크:'
    Write-Host "   $(Get-SetupLink)"
    if (-not (Test-Terminal)) { Die "Then run: $Me tunnel on" "그다음 실행하세요: $Me tunnel on" }
    Say "Waiting for it here. (Ctrl-C stops waiting; later: $Me tunnel on)" "여기서 기다립니다. (Ctrl-C를 누르면 그만 기다립니다. 나중에 하기: $Me tunnel on)"
    while (-not (Test-Account)) { Start-Sleep -Milliseconds ([int](1000 * (Get-Poll 3))) }
  }
  if ((Test-Terminal) -and -not ($addr -and $key)) {
    Write-Host ''
    Say 'In the Tailscale console, https://login.tailscale.com/admin :' 'Tailscale 콘솔 https://login.tailscale.com/admin 에서:'
    Say '  DNS: turn on MagicDNS and HTTPS Certificates, and copy the tailnet name (....ts.net)' '  DNS: MagicDNS와 HTTPS Certificates를 켜고 tailnet 이름(....ts.net)을 복사합니다'
    Say '  Access controls: choose Add Funnel to policy' '  Access controls: Add Funnel to policy를 고릅니다'
    Say '  Settings > Keys: make an auth key (one-off, not ephemeral, no tag)' '  Settings > Keys: 인증 키를 만듭니다(일회용, ephemeral 아님, 태그 없음)'
  }
  while ($true) {
    if (-not $addr) {
      if (-not (Test-Terminal)) { Die 'Give the address with --address and the key in TS_AUTHKEY.' '주소는 --address로, 키는 TS_AUTHKEY로 주세요.' }
      $addr = Read-Host (T 'Tailnet name or address (....ts.net)' 'tailnet 이름이나 주소 (....ts.net)')
    }
    $addr = ($addr.Trim().ToLowerInvariant() -replace '^https?://', '' -replace '/.*$', '')
    if ($addr -match '^[^.]+\.ts\.net$') { $addr = "inkling.$addr" }
    if ($addr -match '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.){2}ts\.net$') { break }
    if (-not (Test-Terminal)) { Die "Not a tailnet address: $addr" "tailnet 주소 모양이 아닙니다: $addr" }
    Say "It has to end in .ts.net. For a domain at Cloudflare see $Docs/OPERATIONS.html, section 21." ".ts.net으로 끝나야 합니다. Cloudflare의 도메인을 쓰려면 $Docs/OPERATIONS.ko.html 의 21번을 보세요."
    $addr = ''
  }
  if (-not $key -and (Test-Terminal)) {
    $s = Read-Host -AsSecureString (T 'Auth key (not shown; empty if this computer was opened before)' '인증 키 (화면에 보이지 않습니다. 전에 연 적이 있으면 비워 두세요)')
    $key = (New-Object Net.NetworkCredential '', $s).Password.Trim()
  }
  if ($key -match '[^A-Za-z0-9_-]') { Die 'That is not an auth key.' '인증 키 모양이 아닙니다.' }
  Say "Opening https://$addr" "https://$addr 을(를) 엽니다."
  # From here until the tunnel is open the key is in .env: whatever ends this, also Ctrl-C, takes it out again.
  $open = $false
  try {
    Set-Settings ([ordered]@{ PUBLIC_URL = "https://$addr"; TUNNEL_NAME = ($addr -split '\.')[0]; TS_AUTHKEY = $key; COMPOSE_FILE = (Get-Files 'compose.local.yaml' 'deploy/compose.tunnel.yaml') })
    $key = ''
    Open-Tunnel $addr
    $open = $true
  } finally {
    if (-not $open -and (Get-Mode) -eq 'tunnel') {
      Set-Local
      docker compose up -d --no-build 2>&1 | Out-Null
      Say "Stopped. Inkling is back at $(Get-LocalUrl), on this computer only." "멈췄습니다. Inkling은 다시 $(Get-LocalUrl) 에서 이 컴퓨터에서만 열립니다."
    }
  }
  $end = (Get-Date).AddSeconds((Get-Wait 90))
  while (-not ($ok = Test-Public "https://$addr") -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds ([int](1000 * (Get-Poll 3))) }
  if (-not $ok) { Say "https://$addr does not answer from here yet. The first certificate can take some minutes; try it from a phone without Wi-Fi." "https://$addr 이(가) 아직 여기서 열리지 않습니다. 첫 인증서에 몇 분 걸리기도 합니다. 와이파이를 끈 휴대폰으로 열어 보세요." }
  Write-Host ''
  Say "Open to others: https://$addr (use it on this computer too)" "밖에서도 열립니다: https://$addr (이 컴퓨터에서도 이 주소를 쓰세요)"
  Say 'It works while this computer is on. New people need a signup key from the Admin page.' '이 컴퓨터가 켜져 있는 동안 열립니다. 새로 오는 사람은 관리자 페이지에서 만든 가입 키가 필요합니다.'
  Say 'In the console choose Machines > Disable key expiry for this machine, or it closes after 180 days.' '콘솔의 Machines에서 이 컴퓨터에 Disable key expiry를 고르세요. 안 그러면 180일 뒤에 닫힙니다.'
  Say 'Connect an AI:' 'AI 연결:'
  Write-Host "   claude mcp add --transport http inkling https://$addr/mcp"
}
function Open-Tunnel([string]$addr) {
  docker compose pull --policy missing
  if ($LASTEXITCODE -ne 0) { Stop-Tunnel 'The download failed.' '받지 못했습니다.' }
  Start-Up @()
  if (-not $script:Started) { $why = Get-TunnelReason; if ($why) { $why = ": $why" }; Stop-Tunnel "The tunnel did not open$why." "터널이 열리지 않았습니다$why." }
  $end = (Get-Date).AddSeconds((Get-Wait 120))
  while (-not (Test-TunnelReady)) {
    if ((Get-Date) -ge $end) {
      docker compose logs --tail 15 --no-log-prefix tunnel
      Stop-Tunnel 'Tailscale did not let this computer in; its log is above. The key may be used up.' 'Tailscale이 이 컴퓨터를 받아 주지 않았습니다. 기록은 위에 있습니다. 이미 쓴 키일 수 있습니다.'
    }
    Start-Sleep -Milliseconds ([int](1000 * (Get-Poll 3)))
  }
  Set-Settings @{ TS_AUTHKEY = '' }   # used once; the login now lives in the tunnel-state volume
  $m = [regex]::Match((Get-Out { docker compose exec -T tunnel tailscale funnel status }), 'https://[a-z0-9.-]+\.ts\.net')
  if ($m.Success -and $m.Value -ne "https://$addr") { Stop-Tunnel "Tailscale gave the address $($m.Value), not https://$addr (is there an older machine of that name in the console?)." "Tailscale이 준 주소는 https://$addr 이(가) 아니라 $($m.Value) 입니다(콘솔에 같은 이름의 옛 컴퓨터가 있나요?)." }
}

# --- the rest ------------------------------------------------------------------------------------------------
function Invoke-Backup([string[]]$a) {
  Assert-Docker
  $what = if ($a.Count) { $a[0] } else { '' }
  switch ($what) {
    '' {
      Backup-Now
      if (-not $script:Backed) { Die "The backup failed. See why: $Me logs backup" "백업에 실패했습니다. 이유 보기: $Me logs backup" }
      Say "Backed up. It is on the same disk as the notes; copy it elsewhere with: $Me backup copy FOLDER" "백업했습니다. 노트와 같은 디스크에 있으니 다른 곳에도 복사하세요: $Me backup copy 폴더"
    }
    'list' { docker compose exec -T backup ls -1r /backups/sets }
    'copy' {
      if ($a.Count -lt 2) { Die "Say where to: $Me backup copy FOLDER" "어디로 복사할지 적으세요: $Me backup copy 폴더" }
      $to = $a[1]; if (-not [IO.Path]::IsPathRooted($to)) { $to = Join-Path $CalledFrom $to }
      $id = Get-LatestSet
      if (-not $id) { Die "There is no backup yet: $Me backup" "아직 백업이 없습니다: $Me backup" }
      New-Item -ItemType Directory -Force -Path $to | Out-Null
      docker compose cp "backup:/backups/sets/$id" $to
      if ($LASTEXITCODE -ne 0) { Die 'The copy failed; the reason is above.' '복사하지 못했습니다. 이유는 위에 있습니다.' }
      Say "Copied to $(Join-Path $to $id). To open it you need the backup passphrase in $Root\.env." "$(Join-Path $to $id) 에 복사했습니다. 열려면 $Root\.env 의 백업 암호가 필요합니다."
    }
    default { Die "Use: $Me backup, $Me backup list or $Me backup copy FOLDER" "이렇게 쓰세요: $Me backup, $Me backup list, $Me backup copy 폴더" }
  }
}
function Invoke-Logs([string[]]$a) {
  Assert-Docker
  if (-not @($a | Where-Object { $_ -notlike '-*' }).Count) { $a += 'app' }
  docker compose logs --tail 100 @a
}
function Invoke-Start {
  Assert-Installed; Assert-Docker; Get-Images @('--quiet'); Start-AndWait
  if (Test-NoAccount) { Show-Summary } else { Say "Inkling is running: $(Get-Address)" "Inkling이 켜졌습니다: $(Get-Address)" }
}
function Invoke-Stop {
  Assert-Installed; Assert-Docker
  docker compose stop
  Say "Stopped. The notes stay. Start it again: $Me start" "껐습니다. 노트는 그대로 있습니다. 다시 켜기: $Me start"
}
function Invoke-Uninstall([string[]]$a) {
  Assert-Installed; Assert-Docker
  $project = Get-Setting 'COMPOSE_PROJECT_NAME'
  if (-not $project) { Die 'COMPOSE_PROJECT_NAME is missing in .env.' '.env에 COMPOSE_PROJECT_NAME이 없습니다.' }
  if ($a -notcontains '--data') {
    if (-not $script:Yes) {
      if (-not (Test-Terminal)) { Die 'There is no terminal to ask on. Add --yes.' '질문할 터미널이 없습니다. --yes를 붙이세요.' }
      if (-not (Confirm-It "Remove the containers? The notes, the backups and $Root stay." "컨테이너를 지울까요? 노트와 백업, $Root 폴더는 남습니다.")) { return }
    }
    docker compose down
    Say "Removed. The notes and the backups are still in Docker's volumes. Bring Inkling back: $Me start" "지웠습니다. 노트와 백업은 Docker 볼륨에 그대로 있습니다. 다시 쓰기: $Me start"
    Say "Delete the notes and the backups too: $Me uninstall --data" "노트와 백업까지 지우기: $Me uninstall --data"
    return
  }
  Say "This deletes every note, every file and every backup of the Inkling called ""$project"" on this machine. It cannot be undone." "이 컴퓨터에 있는 Inkling ""$project""의 노트, 파일, 백업을 모두 지웁니다. 되돌릴 수 없습니다."
  Say "To keep the last backup, copy it out first: $Me backup copy FOLDER" "마지막 백업을 남기려면 먼저 복사하세요: $Me backup copy 폴더"
  $i = [array]::IndexOf($a, '--confirm')
  if ($i -ge 0 -and $i + 1 -lt $a.Count) { $typed = $a[$i + 1] }
  else {
    $script:Yes = $false   # --yes is not enough here
    if (-not (Test-Terminal)) { Die "Add --confirm $project" "--confirm $project 을(를) 붙이세요." }
    $typed = Read-Host (T "Type $project to delete everything" "모두 지우려면 $project 을(를) 입력하세요")
  }
  if ($typed -cne $project) { Die 'Not deleted.' '지우지 않았습니다.' }
  docker compose down -v
  # Those of the overlays that are not in use now stay behind (the tunnel's login). By name, not by label: something else
  # may have come to run under the same project name.
  $ours = @('inkling-db', 'inkling-data', 'inkling-backups', 'inkling-backup-ctl', 'inkling-tunnel-state', 'inkling-rclone-bin', 'caddy-data', 'caddy-config' | ForEach-Object { "${project}_$_" })
  foreach ($v in ((Get-Out { docker volume ls -q }) -split "`n" | Where-Object { $ours -ccontains $_ })) { docker volume rm $v | Out-Null }
  Say "Deleted. $Root stays because its .env opens the backups you copied out. Delete the folder yourself when you do not need it." "지웠습니다. $Root 폴더는 남겨 두었습니다. 그 안의 .env가 있어야 복사해 둔 백업을 열 수 있습니다. 필요 없으면 직접 지우세요."
}
function Invoke-Help {
  Say @'
inkling                      the state and a menu
inkling status [--json]      version, address, last backup
inkling doctor [--json]      looks for common problems and says how to fix them
inkling update               backup, then the new release (--check, --version X.Y.Z)
inkling backup               back up now (copy FOLDER, list)
inkling logs [-f] [SERVICE]  the log (app, db, backup, tunnel)
inkling start | stop
inkling tunnel on | off      an address for others, without a domain
inkling uninstall [--data]   remove it (--data: the notes and backups too)
'@ @'
inkling                      상태와 메뉴
inkling status [--json]      버전, 주소, 마지막 백업
inkling doctor [--json]      흔한 문제를 찾고 고치는 법을 알려 줍니다
inkling update               백업하고 새 버전으로 (--check 확인만, --version X.Y.Z)
inkling backup               지금 백업 (copy 폴더, list)
inkling logs [-f] [서비스]   기록 (app, db, backup, tunnel)
inkling start | stop         켜기 | 끄기
inkling tunnel on | off      도메인 없이 밖에서 접속하기
inkling uninstall [--data]   지우기 (--data: 노트와 백업까지)
'@
}
function Invoke-Menu {
  while ($true) {
    Write-Host ''
    Invoke-Status @()
    if (-not (Test-Terminal) -or [Console]::IsOutputRedirected -or -not (Test-Installed)) { return }
    $mode = Get-Mode
    Write-Host ''
    Say '  1) Update' '  1) 업데이트'
    Say '  2) Back up now' '  2) 지금 백업'
    Say '  3) Look for problems' '  3) 문제 찾기'
    Say '  4) Show the log' '  4) 기록 보기'
    if ($script:Up) { Say '  5) Stop' '  5) 끄기' } else { Say '  5) Start' '  5) 켜기' }
    if ($mode -eq 'local') { Say '  6) Open it to others (tunnel)' '  6) 밖에서도 접속하기 (터널)' }
    if ($mode -eq 'tunnel') { Say '  6) Close the tunnel' '  6) 터널 닫기' }
    Say '  7) Uninstall' '  7) 지우기'
    $r = (Read-Host (T 'Number (Enter to leave)' '번호 (그냥 Enter를 누르면 나갑니다)')).Trim()
    Write-Host ''
    $script:Code = 0
    try {
      switch ($r) {
        '' { return } 'q' { return }
        '1' { Invoke-Update @() } '2' { Invoke-Backup @() } '3' { Invoke-Doctor @() } '4' { Invoke-Logs @() }
        '5' { if ($script:Up) { Invoke-Stop } else { Invoke-Start } }
        '6' { if ($mode -eq 'tunnel') { Invoke-Tunnel @('off') } elseif ($mode -eq 'local') { Invoke-Tunnel @('on') } }
        '7' { Invoke-Uninstall @(); return }
        default { Say 'Choose a number from the list.' '목록에 있는 번호를 고르세요.' }
      }
    } catch { if ($_.Exception.Message -ne 'inkling-stop') { Write-Host $_ } }
    $script:Newest = ''
  }
}

$Yes = "$env:INKLING_YES" -notin '', '0'
$OptPort = $env:INKLING_PORT; $OptAuthKey = $env:TS_AUTHKEY
$Code = 0; $Up = $false; $Newest = ''; $Started = $false; $Backed = $false
$rest = @(); $cmd = ''
foreach ($x in $args) { if ($x -eq '--yes' -or $x -eq '-y') { $Yes = $true } elseif (-not $cmd) { $cmd = "$x" } else { $rest += "$x" } }
Clear-ShellSettings
try {
  switch ($cmd) {
    '' { Invoke-Menu }
    'setup' { Invoke-Setup $rest } 'status' { Invoke-Status $rest } 'doctor' { Invoke-Doctor $rest } 'update' { Invoke-Update $rest } 'rollback' { Invoke-Rollback }
    'tunnel' { Invoke-Tunnel $rest } 'backup' { Invoke-Backup $rest } 'logs' { Invoke-Logs $rest } 'start' { Invoke-Start } 'stop' { Invoke-Stop }
    'uninstall' { Invoke-Uninstall $rest } { $_ -in 'help', '--help', '-h' } { Invoke-Help }
    default { Say "Unknown command: $cmd (notes are handled by another tool, inklingctl)" "모르는 명령입니다: $cmd (노트를 다루는 도구는 inklingctl입니다)"; Invoke-Help; $Code = 2 }
  }
} catch {
  if ($_.Exception.Message -ne 'inkling-stop') { Write-Host $_ }
  $Code = 1
}
exit $Code
