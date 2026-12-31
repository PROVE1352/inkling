#!/usr/bin/env bash
# Looks after an Inkling server on the machine it runs on (docs/adr/3201-*, 3202-*). install.sh puts it into the
# install folder as `inkling`. For the notes themselves there is another tool, inklingctl (apps/cli).
#
#   inkling                      the state in three lines, and a menu
#   inkling status [--json]      version, address, last backup
#   inkling doctor [--json]      looks for common problems and says how to fix them; changes nothing
#   inkling update [--yes]       backup, new release, start, check (--check: only look; --version X.Y.Z)
#   inkling rollback             after a failed update: the old release with the backup made before it
#   inkling backup               back up now; `backup copy DIR` copies the newest one out; `backup list`
#   inkling restore SET          deploy/restore.sh
#   inkling logs [-f] [SERVICE]  the log of the app, or of db, backup, caddy, tunnel
#   inkling start | stop
#   inkling tunnel on|off        a fixed https address for a computer at home (docs/adr/3200-*)
#   inkling link                 `inkling` works from every folder (a link in ~/.local/bin)
#   inkling uninstall [--data]   removes the containers; --data also the notes and the backups
#
# The work is done by docker compose and the other deploy/*.sh scripts. Secrets are written to .env (mode 0600)
# and nowhere else: never in an argument, a message or a log, except the backup passphrase, which is shown once.
# Works with bash 3.2 (macOS). Everything is in functions, so an update can replace this file while it runs.

REPO_URL=https://github.com/PROVE1352/inkling
DOCS_URL=https://prove1352.github.io/inkling/docs
MARKER='# made by the Inkling installer'
MIN_MEMORY=$((850 * 1024 * 1024)) # a "1 GB" server reports a little less
MIN_DISK_KB=$((3 * 1024 * 1024))

# --- messages ------------------------------------------------------------------------------------------------
pick_lang() {
  case "${INKLING_LANG:-}" in en | ko) UI="$INKLING_LANG"; return ;; esac
  local l="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"
  if [ -z "$l" ] && command -v defaults >/dev/null 2>&1; then l="$(defaults read -g AppleLocale 2>/dev/null).UTF-8"; fi
  case "$l" in ko*[Uu][Tt][Ff]*) UI=ko ;; *) UI=en ;; esac
}
say() { if [ "$UI" = ko ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi; }
warn() { say "$@" >&2; }
die() { say "$@" >&2; exit 1; }

# Questions go to the terminal, not to stdin: with `curl … | bash` stdin is the script.
has_tty() { [ "$YES" = 0 ] && { : </dev/tty >/dev/tty; } 2>/dev/null; }
ask() { # EN KO -> REPLY
  { if [ "$UI" = ko ]; then printf '%s ' "$2"; else printf '%s ' "$1"; fi; } >/dev/tty
  REPLY=''
  IFS= read -r REPLY </dev/tty || { printf '\n' >/dev/tty; return 1; }
}
ask_secret() { # the echo is off before the question appears, so that a quick paste does not show either
  local old
  old="$(stty -g </dev/tty)"
  # shellcheck disable=SC2064  # the saved settings of now
  trap "stty $old </dev/tty; exit 130" INT TERM
  stty -echo </dev/tty
  ask "$1" "$2" || true
  stty "$old" </dev/tty
  trap - INT TERM
  printf '\n' >/dev/tty
}
confirm() { # default no
  ask "$1 [y/N]" "$2 [y/N]" || return 1
  case "$REPLY" in [yY]*) return 0 ;; *) return 1 ;; esac
}

# --- .env ----------------------------------------------------------------------------------------------------
env_get() { # read with sed, never sourced
  [ -f .env ] || return 0
  sed -nE "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*[\"']?([^\"'#]*).*/\1/p" .env | tr -d '\r' | tail -n 1 | sed -E 's/[[:space:]]+$//'
}
# KEY VALUE [KEY VALUE …], all of them or none. The values reach awk through its environment, not as arguments.
# .env holds the only copy of the passwords: it is replaced only by a file that was read back and is complete, and
# otherwise this ends the script. It does not count on `set -e`, which is off wherever a caller looks at the result.
env_set() {
  (
    umask 077
    keys='' n=0
    check=("$@")
    while [ $# -gt 0 ]; do
      n=$((n + 1))
      export "K$n=$1" "V$n=$2"
      keys="$keys${keys:+|}$1"
      shift 2
    done
    N=$n awk 'BEGIN { n = ENVIRON["N"] + 0; for (i = 1; i <= n; i++) k[i] = ENVIRON["K" i] "=" }
      { for (i = 1; i <= n; i++) if (index($0, k[i]) == 1) { if (!d[i]) print k[i] ENVIRON["V" i]; d[i] = 1; next } print }
      END { for (i = 1; i <= n; i++) if (!d[i]) print k[i] ENVIRON["V" i] }' .env >.env.new || exit 1
    [ "$(grep -Ev "^($keys)=" .env)" = "$(grep -Ev "^($keys)=" .env.new)" ] || exit 1
    set -- "${check[@]}"
    while [ $# -gt 0 ]; do
      [ "$(sed -n "s/^$1=//p" .env.new)" = "$2" ] || exit 1
      shift 2
    done
    mv -f .env.new .env
  ) || {
    rm -f .env.new
    die "Could not write $ROOT/.env (is the disk full?). It is as it was." "$ROOT/.env 을(를) 쓰지 못했습니다(디스크가 가득 찼나요?). 파일은 그대로입니다."
  }
}
# A variable exported in this shell would win over .env in docker compose, e.g. NODE_ENV or DOMAIN.
forget_shell_settings() {
  local k
  unset COMPOSE COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR COMPOSE_ENV_FILES NODE_OPTIONS
  for k in $(cat .env .env.example 2>/dev/null | sed -nE 's/^(# )?([A-Z][A-Z0-9_]*)=.*/\2/p' | sort -u); do
    case "$k" in PATH | HOME | USER | SHELL | TERM | LANG | LC_* | DOCKER_* | INKLING_LANG) ;; *) unset "$k" ;; esac
  done
}
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
# Easy to copy by hand: 7 groups of 4 from 31 letters and digits that do not look alike (about 138 bits).
passphrase() {
  local a=ABCDEFGHJKMNPQRSTUVWXYZ23456789 out='' n=0 b
  while [ $n -lt 28 ]; do
    for b in $(od -An -tu1 -N64 /dev/urandom); do
      if [ "$b" -ge 248 ] || [ $n -ge 28 ]; then continue; fi
      if [ $n -gt 0 ] && [ $((n % 4)) = 0 ]; then out="$out-"; fi
      out="$out${a:$((b % 31)):1}"
      n=$((n + 1))
    done
  done
  printf '%s' "$out"
}

# --- docker --------------------------------------------------------------------------------------------------
dc() { docker compose "$@"; }
in_app() { dc exec -T app wget -qO- -T 5 "http://127.0.0.1:3000$1" 2>/dev/null </dev/null; }
compose_ok() { # 2.24 or newer: the overlays use !override
  local v major minor
  v="$(docker compose version --short 2>/dev/null)" || return 1
  v="${v#v}"; major="${v%%.*}"; minor="${v#*.}"; minor="${minor%%[!0-9]*}"
  case "$major$minor" in '' | *[!0-9]*) return 1 ;; esac
  [ "$major" -gt 2 ] || { [ "$major" = 2 ] && [ "$minor" -ge 24 ]; }
}
docker_problem() { # sets P_EN P_KO F_EN F_KO F_CMD when Docker cannot be used
  local out
  F_CMD=''
  if ! command -v docker >/dev/null 2>&1; then
    P_EN='Docker is not installed'; P_KO='Docker가 없습니다'
    F_EN='Get it from https://docs.docker.com/get-docker/ and start it.'; F_KO='https://docs.docker.com/get-docker/ 에서 설치하고 켜세요.'
  elif ! out="$(docker info 2>&1 >/dev/null)"; then
    case "$out" in
      *[Pp]ermission\ denied*)
        P_EN='This user may not use Docker'; P_KO='이 사용자는 Docker를 쓸 수 없습니다'
        F_CMD="sudo usermod -aG docker $(id -un)"
        F_EN="Allow it with the command below, then sign out and in again: $F_CMD"; F_KO="다음 명령으로 허용하고 로그아웃했다가 다시 들어오세요: $F_CMD" ;;
      *)
        P_EN='Docker is not running'; P_KO='Docker가 꺼져 있습니다'
        if [ "$(uname -s)" = Darwin ]; then F_EN='Open Docker Desktop and wait until it says it is running.'; F_KO='Docker Desktop을 열고 켜질 때까지 기다리세요.'
        else F_CMD='sudo systemctl start docker'; F_EN="Start it: $F_CMD (or open Docker Desktop)"; F_KO="켜세요: $F_CMD (또는 Docker Desktop 열기)"; fi ;;
    esac
  elif ! compose_ok; then
    P_EN='Docker Compose 2.24 or newer is needed'; P_KO='Docker Compose 2.24 이상이 필요합니다'
    F_EN='Update Docker: https://docs.docker.com/compose/install/'; F_KO='Docker를 업데이트하세요: https://docs.docker.com/compose/install/'
  else return 1; fi
}
need_docker() { if docker_problem; then die "$P_EN. $F_EN" "$P_KO. $F_KO"; fi; }

installed() { [ -f .env ] && [ ! -e .git ] && grep -qF "$MARKER" .env; }
need_installed() {
  if [ -e .git ]; then
    die "This Inkling came with Git, so this command leaves it alone. See $DOCS_URL/OPERATIONS.html, Upgrades, for its own way." \
      "이 Inkling은 Git으로 받은 것이라 이 명령은 건드리지 않습니다. $DOCS_URL/OPERATIONS.ko.html 의 업그레이드 부분을 보세요."
  fi
  installed || die "Inkling is not set up here yet. Run the install line again." "여기에는 아직 설치가 끝나지 않았습니다. 설치 명령을 다시 실행하세요."
}
mode() {
  case "$(env_get COMPOSE_FILE)" in
    *compose.tunnel.yaml*) echo tunnel ;;
    *compose.caddy.yaml*) echo server ;;
    *compose.local.yaml*) echo local ;;
    *) echo other ;;
  esac
}
local_url() { local p; p="$(env_get INKLING_PORT)"; echo "http://localhost:${p##*:}"; }
address() { local u; u="$(env_get PUBLIC_URL)"; echo "${u:-http://localhost:3000}"; }

port_busy() {
  if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then return 0; fi
  if command -v ss >/dev/null 2>&1; then [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]; else return 1; fi
}
free_port() {
  local p
  for p in 3000 3987 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010; do
    port_busy "$p" || { echo "$p"; return 0; }
  done
  return 1
}

# Waits until the app answers and reaches its database. 1 = it keeps stopping, 2 = still starting.
wait_ready() {
  local end first='' cid st
  end=$(($(date +%s) + ${INKLING_WAIT:-300}))
  say 'Starting; this can take a minute.' '켜는 중입니다. 1분쯤 걸릴 수 있습니다.'
  while :; do
    if in_app /api/health/ready >/dev/null; then return 0; fi
    cid="$(dc ps -aq app 2>/dev/null | head -n 1)" || cid=''
    if [ -n "$cid" ]; then
      st="$(docker inspect -f '{{.RestartCount}} {{.State.Status}}' "$cid" 2>/dev/null)" || st=''
      [ -n "$first" ] || first="${st%% *}"
      case "$st" in *exited | *dead) return 1 ;; esac
      if [ -n "$st" ] && [ "$((${st%% *} - ${first:-0}))" -ge 3 ]; then return 1; fi
    fi
    [ "$(date +%s)" -lt "$end" ] || return 2
    sleep "${INKLING_POLL:-2}"
  done
}
# `up` never builds (there is no source here); images come from `pull` before it.
up() { dc up -d --no-build "$@"; }
account_missing() { case "$(in_app /api/auth/mode)" in *'"setupPending":true'*) return 0 ;; *) return 1 ;; esac; }
account_there() { case "$(in_app /api/auth/mode)" in *'"setupPending":false'*) return 0 ;; *) return 1 ;; esac; } # an app that does not answer is neither
# The newest link that the server printed itself. The log also holds addresses that strangers asked for, so only its own
# line counts ("[inkling]   <address>/setup?code=…", firstAdminSetup.ts), and only with this server's address.
setup_link() {
  local start line link=''
  start="$(address)"
  start="[inkling]   ${start%/}/setup?code="
  while IFS= read -r line; do
    line="${line%$'\r'}"
    case "$line" in "$start"*) ;; *) continue ;; esac
    case "${line#"$start"}" in '' | *[!A-Z0-9-]*) continue ;; esac
    link="${line#"[inkling]   "}"
  done < <(dc logs --no-log-prefix app 2>/dev/null)
  printf '%s' "$link"
}

start_and_wait() {
  local rc=0
  up || die "Docker could not start Inkling (the reason is above). Look for problems with: $ME doctor" "Docker가 Inkling을 켜지 못했습니다(이유는 위에 있습니다). 문제 찾기: $ME doctor"
  wait_ready || rc=$?
  if [ $rc = 1 ]; then
    dc logs --tail 20 app >&2 || true
    die "Inkling stops while starting; the end of its log is above. Look for problems with: $ME doctor" "Inkling이 켜지다가 멈춥니다. 기록의 끝부분이 위에 있습니다. 문제 찾기: $ME doctor"
  elif [ $rc = 2 ]; then
    die "Inkling is still starting. Look again in a few minutes: $ME status    Its log: $ME logs" "아직 켜지는 중입니다. 몇 분 뒤에 다시 보세요: $ME status    기록 보기: $ME logs"
  fi
}

# --- setup (called by install.sh) ----------------------------------------------------------------------------
lower() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }
valid_host() { case "$1" in *[!a-z0-9.-]*) return 1 ;; esac; printf '%s\n' "$1" | grep -Eqx '([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]' && [ ${#1} -le 253 ]; }
clean_host() { local h; h="$(lower "$1" | tr -d '[:space:]')"; h="${h#https://}"; h="${h#http://}"; printf '%s' "${h%%/*}"; }

problem() { # EN KO: one line that says what is wrong and what to do
  PROBLEMS=$((PROBLEMS + 1))
  if [ "$UI" = ko ]; then printf '문제: %s\n' "$2"; else printf 'Problem: %s\n' "$1"; fi >&2
}
only_ips() { grep -Eo '^([0-9]{1,3}(\.[0-9]{1,3}){3}|[0-9a-fA-F]*:[0-9a-fA-F:]+)$' | grep -Ev '^(127\.|::1$)' | sort -u; }
resolve() {
  if command -v dig >/dev/null 2>&1; then { dig +short +time=3 +tries=2 A "$1"; dig +short +time=3 +tries=2 AAAA "$1"; } 2>/dev/null | only_ips
  elif command -v host >/dev/null 2>&1; then host -W 3 "$1" 2>/dev/null | awk '/address/ { print $NF }' | only_ips
  elif command -v getent >/dev/null 2>&1; then getent ahosts "$1" 2>/dev/null | awk '{ print $1 }' | only_ips
  elif command -v dscacheutil >/dev/null 2>&1; then dscacheutil -q host -a name "$1" 2>/dev/null | awk '/address:/ { print $2 }' | only_ips
  else return 3; fi
}
own_ips() { # the addresses of this machine, and the one the internet sees (behind a cloud's NAT they differ)
  {
    if command -v ip >/dev/null 2>&1; then ip -o addr show scope global 2>/dev/null | awk '{ sub("/.*", "", $4); print $4 }'
    elif command -v ifconfig >/dev/null 2>&1; then ifconfig 2>/dev/null | awk '/inet/ { print $2 }'; fi
    curl -fsS --max-time 6 https://checkip.amazonaws.com 2>/dev/null || true
  } | only_ips
}
one_line() { tr '\n' ' ' | sed 's/ $//'; }

# 0 = the domain leads here, 1 = it leads elsewhere, 2 = no address, 3 = cannot tell. Sets D_AT and D_OWN.
check_domain() {
  local rc=0
  D_OWN='?'
  D_AT="$(resolve "$1")" || rc=$?
  if [ $rc = 3 ]; then return 3; fi
  [ -n "$D_AT" ] || return 2
  D_OWN="$(own_ips)" || true
  [ -n "$D_OWN" ] || return 3
  if printf '%s\n' "$D_AT" | grep -Fxq -f <(printf '%s\n' "$D_OWN"); then return 0; fi
  D_AT="$(printf '%s\n' "$D_AT" | one_line)"
  D_OWN="$(printf '%s\n' "$D_OWN" | grep -Ev '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|f[cd]|fe80)' | one_line)" || true
  return 1
}
free_disk_kb() { # the smaller of this folder and Docker's own (on macOS and Windows that one is inside its VM)
  local root here there
  here="$(df -Pk . | awk 'NR == 2 { print $4 }')"
  root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" || root=''
  there=''
  if [ -n "$root" ] && [ -d "$root" ]; then there="$(df -Pk "$root" 2>/dev/null | awk 'NR == 2 { print $4 }')"; fi
  if [ -n "$there" ] && [ "$there" -lt "$here" ]; then echo "$there"; else echo "$here"; fi
}
check_resources() {
  local mem disk
  mem="$(docker info --format '{{.MemTotal}}' 2>/dev/null)" || mem=''
  case "$mem" in '' | *[!0-9]*) ;; *)
    if [ "$mem" -lt "$MIN_MEMORY" ]; then
      problem "Docker has $((mem / 1048576)) MB of memory and Inkling needs 1 GB. Use a larger server, or raise it in Docker Desktop: Settings > Resources." \
        "Docker가 쓸 수 있는 메모리가 $((mem / 1048576)) MB인데 1 GB가 필요합니다. 더 큰 서버를 쓰거나 Docker Desktop의 Settings > Resources에서 늘리세요."
    fi ;;
  esac
  disk="$(free_disk_kb)"
  if [ "$disk" -lt "$MIN_DISK_KB" ]; then
    problem "Only $((disk / 1024)) MB of disk are free and Inkling needs 3 GB. Delete something and run this again." \
      "디스크가 $((disk / 1024)) MB만 남았는데 3 GB가 필요합니다. 비운 뒤 다시 실행하세요."
  fi
}
check_server() { # DOMAIN
  local rc=0 p
  say "Checking that $1 leads to this server (asks checkip.amazonaws.com for its public address)." \
    "$1 이(가) 이 서버를 가리키는지 확인합니다(서버의 공인 주소는 checkip.amazonaws.com에 묻습니다)."
  check_domain "$1" || rc=$?
  case $rc in
    1) problem "$1 leads to $D_AT, but this server is ${D_OWN:-?}. At your domain provider set the A record of $1 to this server, wait a few minutes, run this again." \
      "$1 은(는) $D_AT 을(를) 가리키는데 이 서버는 ${D_OWN:-?} 입니다. 도메인 업체에서 $1 의 A 레코드를 이 서버로 바꾸고 몇 분 뒤 다시 실행하세요." ;;
    2) problem "$1 has no address yet. At your domain provider add an A record for it with this server's address, wait a few minutes, run this again." \
      "$1 에 아직 주소가 없습니다. 도메인 업체에서 이 서버의 주소로 A 레코드를 만들고 몇 분 뒤 다시 실행하세요." ;;
    3) say "Could not check the domain; going on." "도메인은 확인하지 못했습니다. 계속합니다." ;;
  esac
  for p in 80 443; do
    if port_busy $p; then
      problem "Port $p is taken by another program (often nginx or apache). See which: sudo ss -ltnp 'sport = :$p'   Stop it and run this again." \
        "포트 $p 을(를) 다른 프로그램이 쓰고 있습니다(nginx나 apache인 경우가 많습니다). 찾기: sudo ss -ltnp 'sport = :$p'   끈 뒤 다시 실행하세요."
    fi
  done
}

# Data of an Inkling that this folder knows nothing about: never start an empty one next to it by accident.
check_other_installs() { # PROJECT NAME_GIVEN
  local vols v dir
  vols="$(docker volume ls -q 2>/dev/null | grep -E '_(inkling|nodian)-db$' || true)"
  v="$(printf '%s\n' "$vols" | grep -E "^$1_(inkling|nodian)-db\$" | head -n 1 || true)"
  if [ -z "$v" ] && [ "$2" = 0 ]; then v="$(printf '%s\n' "$vols" | head -n 1)"; fi
  [ -n "$v" ] || return 0
  dir="$(docker ps -a --filter "volume=$v" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | head -n 1)" || dir=''
  say "There is already an Inkling on this machine: Docker volume $v${dir:+, folder $dir}." "이 컴퓨터에 이미 Inkling이 있습니다: Docker 볼륨 $v${dir:+, 폴더 $dir}." >&2
  if [ -n "$dir" ] && [ -d "$dir" ] && [ "$dir" != "$ROOT" ]; then
    say "Nothing was started and nothing was changed, so its notes are safe. Look after it from its own folder." \
      "아무것도 켜거나 바꾸지 않았으니 그 노트는 그대로입니다. 그 폴더에서 관리하세요." >&2
  else
    say "Nothing was started and nothing was changed, so its notes are safe, but its settings are gone. Put your copy of its .env into $ROOT and run the install line again." \
      "아무것도 켜거나 바꾸지 않았으니 그 노트는 그대로입니다. 다만 설정 파일이 없습니다. 보관해 둔 .env를 $ROOT 에 넣고 설치 명령을 다시 실행하세요." >&2
  fi
  case "$v" in *_nodian-db)
    say "It is from 0.18 or older. How to update it: $DOCS_URL/OPERATIONS.html, Upgrading to 0.19." "0.18 이하에서 만든 것입니다. 업데이트 방법: $DOCS_URL/OPERATIONS.ko.html 의 0.19 업그레이드." >&2 ;;
  esac
  die "For a second, separate one give a name and a folder: --name inkling2 --dir ~/inkling2" "따로 하나 더 설치하려면 이름과 폴더를 정하세요: --name inkling2 --dir ~/inkling2"
}
# Something else that runs under our project name: compose would take its containers for ours and replace them.
check_name_free() { # PROJECT
  local label="label=com.docker.compose.project=$1"
  if [ -n "$(docker ps -aq --filter "$label" 2>/dev/null)" ] || [ -n "$(docker volume ls -q --filter "$label" 2>/dev/null)" ]; then
    die "Docker already has containers or volumes of something else called \"$1\". Nothing was started. Give this one another name: --name ${1}2" \
      "Docker에 이미 \"$1\"(이)라는 이름을 쓰는 다른 것의 컨테이너나 볼륨이 있습니다. 아무것도 켜지 않았습니다. 다른 이름을 정하세요: --name ${1}2"
  fi
}

time_zone() {
  local z=''
  if [ -L /etc/localtime ]; then z="$(readlink /etc/localtime | sed -n 's#.*/zoneinfo/##p')"; fi
  if [ -z "$z" ] && [ -f /etc/timezone ]; then z="$(head -n 1 /etc/timezone)"; fi
  if printf '%s\n' "$z" | grep -Eqx '[A-Za-z0-9_+/-]+'; then printf '%s' "$z"; else printf UTC; fi
}
write_env() { # MODE PROJECT PORT DOMAIN RELEASE
  local files url
  if [ "$1" = server ]; then files=compose.yaml:deploy/compose.caddy.yaml; url="https://$4"
  else files=compose.yaml:compose.local.yaml; url="http://localhost:$3"; fi
  umask 077
  # Written in full before it gets its name: a .env that is there is complete.
  cat >.env.new <<ENV || die "Could not write $ROOT/.env.new (is the disk full?)." "$ROOT/.env.new 을(를) 쓰지 못했습니다(디스크가 가득 찼나요?)."
$MARKER. All settings: .env.example. Change something, then: ./inkling start
# It holds the passwords and keys of this server. Keep a copy somewhere safe and show it to nobody.
COMPOSE_PROJECT_NAME=$2
COMPOSE_FILE=$files
COMPOSE_PATH_SEPARATOR=:
COMPOSE_PROFILES=backup
# Name of the volumes and the database. Never change it: Inkling would start empty.
INKLING_DATA_NAME=inkling
# Moved forward by ./inkling update
INKLING_VERSION=$5
INKLING_PORT=127.0.0.1:${3:-3000}
PUBLIC_URL=$url
DOMAIN=$4
COOKIE_SECURE=0
POSTGRES_PASSWORD=$(hex 24)
APP_SECRET_KEY=$(hex 32)
BACKUP_ENABLED=1
# Without it nobody can open the backups.
BACKUP_PASSPHRASE=$(passphrase)
DEFAULT_LOCALE=$UI
TZ=$(time_zone)
TUNNEL_NAME=inkling
TS_AUTHKEY=
ENV
  [ "$(tail -n 1 .env.new)" = TS_AUTHKEY= ] || die "Could not write $ROOT/.env.new (is the disk full?)." "$ROOT/.env.new 을(를) 쓰지 못했습니다(디스크가 가득 찼나요?)."
  mv -f .env.new .env
}

summary() { # after setup and start; `brief` when the tunnel comes next and tells the rest itself
  local url link='' pass
  url="$(address)"
  if account_missing; then link="$(setup_link)" || link=''; fi
  echo
  say "Inkling $(env_get INKLING_VERSION) is running: $url" "Inkling $(env_get INKLING_VERSION) 이(가) 켜졌습니다: $url"
  if [ "${1:-}" != brief ]; then
    echo
    next_steps "$url" "$link"
  fi
  if [ -n "$link" ]; then
    pass="$(env_get BACKUP_PASSPHRASE)"
    if [ -n "$pass" ]; then
      echo
      say "Backup passphrase: $pass" "백업 암호: $pass"
      say "Write it down somewhere else. Without it nobody can open the backups. It is also in $ROOT/.env." \
        "다른 곳에도 적어 두세요. 잃어버리면 백업을 열 수 없습니다. $ROOT/.env 에도 있습니다."
    fi
  fi
  if [ "${1:-}" != brief ]; then
    echo
    say "Update, back up, stop: $ME" "업데이트, 백업, 끄기: $ME"
  fi
}
next_steps() { # URL LINK
  local url="$1" link="$2"
  if [ -n "$link" ]; then
    say "1. Create your account. This link works once:" "1. 계정을 만드세요. 한 번만 쓸 수 있는 링크입니다:"
    echo "   $link"
  else say "1. Open $url and sign in." "1. $url 을(를) 열고 로그인하세요."; fi
  case "$url" in
    https://*)
      say "2. Connect an AI, for example Claude Code, then sign in with /mcp:" "2. AI를 연결하세요. 예를 들어 Claude Code에서는 이 명령 다음에 /mcp로 로그인합니다:"
      echo "   claude mcp add --transport http inkling $url/mcp" ;;
    *)
      say "2. Connect an AI: make a token at $url/settings/connections, then for example" "2. AI를 연결하세요. $url/settings/connections 에서 토큰을 만들고, 예를 들면"
      echo "   claude mcp add --transport http inkling $url/mcp --header \"Authorization: Bearer <token>\"" ;;
  esac
}

public_ok() { curl -fsS --max-time 10 -o /dev/null "$1/api/health" 2>/dev/null; }
wait_public() { # URL SECONDS
  local end
  end=$(($(date +%s) + ${INKLING_WAIT_PUBLIC:-$2}))
  while ! public_ok "$1"; do
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep "${INKLING_POLL:-3}"
  done
}

cmd_setup() {
  local domain="${INKLING_DOMAIN:-}" port="$OPT_PORT" project="${INKLING_NAME:-}" tunnel="${INKLING_TUNNEL:-0}" skip=0 release='' m='' named=0 given=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) domain="$2"; shift ;;
      --port) port="$2"; shift ;;
      --name) project="$2"; shift ;;
      --release) release="$2"; shift ;;
      --tunnel) tunnel=1 ;;
      --skip-checks) skip=1 ;;
      *) die "Unknown option: $1" "모르는 옵션입니다: $1" ;;
    esac
    shift
  done
  need_docker
  [ ! -e .git ] || need_installed
  if [ -f .env ]; then
    if [ -n "$domain" ] && [ "$(clean_host "$domain")" != "$(env_get DOMAIN)" ]; then given="$given --domain $domain"; fi
    if [ -n "$port" ] && [ "$(local_url)" != "http://localhost:$port" ]; then given="$given --port $port"; fi
    if [ -n "$project" ] && [ "$project" != "$(env_get COMPOSE_PROJECT_NAME)" ]; then given="$given --name $project"; fi
    if [ "$tunnel" = 1 ] && [ "$(mode)" != tunnel ]; then given="$given --tunnel"; fi
    installed || die "$ROOT/.env was not made by the installer; it is left alone." "$ROOT/.env 은(는) 설치 스크립트가 만든 것이 아니라서 그대로 두었습니다."
    say "Inkling $(env_get INKLING_VERSION) is already installed in $ROOT. Settings and notes stay as they are; starting it." \
      "Inkling $(env_get INKLING_VERSION) 이(가) 이미 $ROOT 에 있습니다. 설정과 노트는 그대로 두고 켭니다."
    if [ -n "$given" ]; then say "These options are for a new install and were not used:$given" "새로 설치할 때 쓰는 옵션이라 쓰지 않았습니다:$given"; fi
    dc pull --policy missing || die "$(pull_failed en)" "$(pull_failed ko)"
    start_and_wait
    summary
    return
  fi
  [ -n "$release" ] || die "Run the install line again." "설치 명령을 다시 실행하세요."
  if [ -n "$project" ]; then named=1; else project=inkling; fi
  case "$project" in *[!a-z0-9_-]* | [_-]*) die "--name takes small letters, digits, - and _." "--name에는 영어 소문자, 숫자, -, _만 쓸 수 있습니다." ;; esac
  check_other_installs "$project" $named
  check_name_free "$project"

  if [ -n "$domain" ]; then m=server
  elif [ "$tunnel" = 1 ]; then m=tunnel
  elif has_tty; then
    echo
    say "Where should Inkling run?" "Inkling을 어디에 켤까요?"
    say "  1) On this computer, only for me (just press Enter)" "  1) 이 컴퓨터에서 나만 쓰기 (그냥 Enter)"
    say "  2) On this server, with a domain name, for a team" "  2) 이 서버에 도메인을 붙여 팀이 쓰기"
    say "  3) On this computer, with an address others can open (no domain; needs a Tailscale account)" "  3) 이 컴퓨터에 켜고 밖에서도 접속하기 (도메인 없이, Tailscale 계정 필요)"
    while [ -z "$m" ]; do
      ask "1, 2 or 3 [1]:" "1, 2, 3 중 하나 [1]:" || exit 1
      case "$REPLY" in '' | 1) m=local ;; 2) m=server ;; 3) m=tunnel ;; esac
    done
    if [ $m = server ]; then
      while :; do
        ask "Domain (for example notes.example.com):" "도메인 (예: notes.example.com):" || exit 1
        domain="$(clean_host "$REPLY")"
        if valid_host "$domain"; then break; fi
        say "That is not a domain name." "도메인 모양이 아닙니다."
      done
    fi
  elif [ "$YES" = 1 ]; then m=local
  else
    die "There is no terminal to ask on. Say what you want: --yes (this computer only) or --domain notes.example.com" \
      "질문할 터미널이 없습니다. 옵션으로 정하세요: --yes (이 컴퓨터에서만) 또는 --domain notes.example.com"
  fi

  PROBLEMS=0
  check_resources
  if [ $m = server ]; then
    domain="$(clean_host "$domain")"
    valid_host "$domain" || die "Not a domain name: $domain" "도메인 모양이 아닙니다: $domain"
    check_server "$domain"
  elif [ -n "$port" ]; then
    case "$port" in *[!0-9]*) die "--port takes a number." "--port에는 숫자를 쓰세요." ;; esac
    if port_busy "$port"; then problem "Port $port is taken. Choose another with --port, or leave it out." "포트 $port 을(를) 이미 쓰고 있습니다. --port로 다른 번호를 정하거나 빼세요."; fi
  else
    port="$(free_port)" || die "No free port among 3000-3010. Give one with --port." "3000-3010 중에 빈 포트가 없습니다. --port로 정하세요."
  fi
  if [ $PROBLEMS -gt 0 ] && [ $skip = 0 ]; then
    if ! has_tty || ! confirm "Go on anyway?" "그래도 계속할까요?"; then
      die "Stopped. Nothing was started." "멈췄습니다. 아무것도 켜지 않았습니다."
    fi
  fi

  write_env "$([ $m = server ] && echo server || echo local)" "$project" "$port" "$domain" "$release"
  forget_shell_settings
  say "Downloading Inkling and its database; the first time takes some minutes." "Inkling과 데이터베이스를 받는 중입니다. 처음에는 몇 분 걸립니다."
  dc pull --policy missing || die "$(pull_failed en)" "$(pull_failed ko)"
  start_and_wait
  if [ $m = server ]; then
    say "Waiting for the certificate of $domain." "$domain 의 인증서를 기다립니다."
    if ! wait_public "https://$domain" 120; then
      warn "https://$domain does not answer yet. Open ports 80 and 443 in the firewall of your server provider; the certificate then comes by itself. Look with: $ME doctor" \
        "https://$domain 이(가) 아직 답하지 않습니다. 서버 업체의 방화벽에서 80과 443 포트를 여세요. 인증서는 그다음 저절로 받습니다. 확인: $ME doctor"
    fi
  fi
  if [ $m = tunnel ] && has_tty; then
    summary brief
    echo
    cmd_tunnel on
  else
    summary
    if [ $m = tunnel ]; then say "After you have made your account, open it to others with: $ME tunnel on" "계정을 만든 다음 밖에서 접속할 주소를 여세요: $ME tunnel on"; fi
  fi
}
pull_failed() {
  local UI="$1"
  say "The download did not finish (the reason is above). Nothing was started. If it says the image is not found, the release is minutes old: try again later. Then: $ME start" \
    "다 받지 못했습니다(이유는 위에 있습니다). 아무것도 켜지 않았습니다. 이미지를 찾을 수 없다고 나오면 방금 나온 버전이니 조금 뒤에 다시 하세요. 이어서 하기: $ME start"
}

# --- state: every fact has a fixed id, a state and, when something is wrong, a way to fix it ----------------------
# OUT=text prints them, OUT=json collects them for --json (an admin screen may show the same ones, docs/adr/3202-*).
json_string() { printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/'; }
item() { # ID ok|warn|fail EN KO [FIX_EN FIX_KO [COMMAND]]
  local text fix
  if [ "$UI" = ko ]; then text="$4"; fix="${6:-}"; else text="$3"; fix="${5:-}"; fi
  if [ "$2" = fail ]; then FAILED=1; fi
  if [ "$2" != ok ]; then WORRIES=$((WORRIES + 1)); fi
  if [ "$OUT" = json ]; then
    ITEMS="$ITEMS${ITEMS:+,}{\"id\":\"$1\",\"state\":\"$2\",\"message\":$(json_string "$text"),\"fix\":$([ -n "$fix" ] && json_string "$fix" || printf null),\"command\":$([ -n "${7:-}" ] && json_string "$7" || printf null)}"
  else
    printf '%-5s %s\n' "$2" "$text"
    if [ -n "$fix" ]; then printf '      %s\n' "$fix"; fi
  fi
}
finish_items() { # COMMAND
  if [ "$OUT" = json ]; then
    printf '{"schema":1,"command":"%s","ok":%s,"items":[%s]}\n' "$1" "$([ $FAILED = 0 ] && echo true || echo false)" "$ITEMS"
  fi
}

newer() { # is $1 a newer release than $2
  awk -v a="$1" -v b="$2" 'BEGIN { split(a, x, "."); split(b, y, "."); for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 > y[i] + 0); exit 1 }'
}
valid_version() { case "$1" in *[!0-9.]*) return 1 ;; esac; printf '%s\n' "$1" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+'; }
newest_release() { # asks GitHub once per run
  if [ -z "${NEWEST:-}" ]; then
    NEWEST="$(curl -fsSLI --proto '=https' --max-time "$1" -o /dev/null -w '%{url_effective}' "$REPO_URL/releases/latest" 2>/dev/null)" || NEWEST=''
    NEWEST="${NEWEST##*/tag/v}"
    valid_version "$NEWEST" || NEWEST=unknown
  fi
}
current_version() {
  local v
  v="$(env_get INKLING_VERSION)"
  if ! valid_version "$v"; then v="$(in_app /api/version | sed -nE 's/.*"version":"([^"]*)".*/\1/p')"; fi
  printf '%s' "${v:-?}"
}
# Sets B_AT (time of the last good backup), B_HOURS, B_FAIL (reason, when the newest attempt failed).
read_backup() {
  local out
  B_AT=''; B_HOURS=''; B_FAIL=''
  # shellcheck disable=SC2016  # expanded in the container
  out="$(dc exec -T backup bash -c 'g() { perl /scripts/json.pl get /backups/status.json "$1" 2>/dev/null; }
    a=$(g lastSuccess.at); f=$(g lastFailure.at); h=
    [ -z "$a" ] || h=$((($(date +%s) - $(date -d "$a" +%s)) / 3600))
    if [[ -n "$f" && "$f" > "$a" ]]; then m=$(g lastFailure.message); fi
    printf "%s|%s|%s\n" "$a" "$h" "${m:-}"' 2>/dev/null </dev/null)" || return 1
  B_AT="${out%%|*}"; out="${out#*|}"; B_HOURS="${out%%|*}"; B_FAIL="${out#*|}"
}
ago() { if [ "$1" -lt 48 ]; then say "$1 hours ago" "$1시간 전"; else say "$(($1 / 24)) days ago" "$(($1 / 24))일 전"; fi; }

fact_docker() {
  if docker_problem; then item docker fail "$P_EN" "$P_KO" "$F_EN" "$F_KO" "$F_CMD"; return 1; fi
  item docker ok "Docker is running" "Docker가 켜져 있습니다"
}
fact_version() { item version ok "Inkling $V_NOW" "Inkling $V_NOW"; }
fact_update() {
  newest_release 5
  if [ "$NEWEST" = unknown ]; then item update warn "Could not look up the newest release" "최신 버전을 확인하지 못했습니다"
  elif newer "$NEWEST" "$V_NOW"; then item update warn "Inkling $NEWEST is out: $REPO_URL/releases/tag/v$NEWEST" "Inkling $NEWEST 이(가) 나왔습니다: $REPO_URL/releases/tag/v$NEWEST" "Update: $ME update" "업데이트: $ME update" "$ME update"
  else item update ok "This is the newest release" "최신 버전입니다"; fi
}
fact_app() { # sets APP_UP
  APP_UP=0
  if in_app /api/health/ready >/dev/null; then APP_UP=1; item app ok "Inkling is running" "Inkling이 켜져 있습니다"
  elif [ -n "$(dc ps -q app 2>/dev/null)" ]; then item app fail "Inkling is started but does not answer" "Inkling이 켜졌지만 답하지 않습니다" "See why: $ME logs" "이유 보기: $ME logs" "$ME logs"
  else item app fail "Inkling is stopped" "Inkling이 꺼져 있습니다" "Start it: $ME start" "켜기: $ME start" "$ME start"; fi
}
fact_address() {
  case "$(mode)" in
    local) item address ok "$(address) (this computer only)" "$(address) (이 컴퓨터에서만)" ;;
    tunnel) item address ok "$(address) (tunnel)" "$(address) (터널)" ;;
    *) item address ok "$(address)" "$(address)" ;;
  esac
}
fact_backup() {
  local fix_en="Back up now: $ME backup" fix_ko="지금 백업: $ME backup"
  if [ "$(env_get BACKUP_ENABLED)" = 0 ]; then
    item backup warn "Nightly backups are off" "매일 하는 백업이 꺼져 있습니다" "Set BACKUP_ENABLED=1 in $ROOT/.env, then: $ME start" "$ROOT/.env 에서 BACKUP_ENABLED=1로 바꾸고: $ME start" "$ME start"
  elif ! read_backup; then
    item backup fail "The backup service is not running" "백업 서비스가 꺼져 있습니다" "Start it: $ME start" "켜기: $ME start" "$ME start"
  elif [ -n "$B_FAIL" ]; then item backup fail "The last backup failed: $B_FAIL" "마지막 백업이 실패했습니다: $B_FAIL" "See why: $ME logs backup" "이유 보기: $ME logs backup" "$ME logs backup"
  elif [ -z "$B_AT" ]; then item backup warn "No backup yet; the first one runs tonight" "아직 백업이 없습니다. 첫 백업은 오늘 밤에 합니다" "$fix_en" "$fix_ko" "$ME backup"
  elif [ "$B_HOURS" -ge 48 ]; then
    item backup "$([ "$B_HOURS" -ge 168 ] && echo fail || echo warn)" "The last backup is old: $B_AT ($(UI=en ago "$B_HOURS"))" "마지막 백업이 오래됐습니다: $B_AT ($(UI=ko ago "$B_HOURS"))" "$fix_en" "$fix_ko" "$ME backup"
  else item backup ok "Last backup: $B_AT ($(UI=en ago "$B_HOURS"))" "마지막 백업: $B_AT ($(UI=ko ago "$B_HOURS"))"; fi
}
fact_settings() {
  local k missing='' perm
  for k in POSTGRES_PASSWORD INKLING_DATA_NAME APP_SECRET_KEY PUBLIC_URL; do [ -n "$(env_get $k)" ] || missing="$missing $k"; done
  perm="$(ls -ln .env 2>/dev/null | cut -c5-10)"
  if [ ! -f .env ]; then item settings fail "There is no .env in $ROOT" "$ROOT 에 .env가 없습니다" "Put your copy of it back" "보관해 둔 사본을 되돌려 놓으세요"
  elif [ -n "$missing" ]; then item settings fail "Missing in .env:$missing" ".env에 빠진 것:$missing" "Fill them in; what they mean is in .env.example" "채우세요. 뜻은 .env.example에 있습니다"
  elif [ "$perm" != '------' ]; then item settings warn "Other users of this machine can read .env" "이 컴퓨터의 다른 사용자가 .env를 읽을 수 있습니다" "Close it: chmod 600 $ROOT/.env" "막기: chmod 600 $ROOT/.env" "chmod 600 $ROOT/.env"
  else item settings ok "Settings are complete" "설정이 다 있습니다"; fi
}
fact_account() {
  local link
  [ "$APP_UP" = 1 ] || return 0
  if account_missing; then
    link="$(setup_link)" || link=''
    item account warn "There is no account yet" "아직 계정이 없습니다" "Open this link and create it: $link" "이 링크를 열어 만드세요: $link"
  else item account ok "There is an administrator account" "관리자 계정이 있습니다"; fi
}
fact_passphrase() {
  if [ -n "$(env_get BACKUP_PASSPHRASE)" ]; then item backup_passphrase ok "Backups are encrypted; the passphrase is in $ROOT/.env (keep a copy elsewhere)" "백업은 암호화됩니다. 암호는 $ROOT/.env 에 있습니다(다른 곳에도 적어 두세요)"
  else item backup_passphrase warn "Backups are not encrypted" "백업이 암호화되지 않습니다" "Set BACKUP_PASSPHRASE in $ROOT/.env, keep a copy, then: $ME start" "$ROOT/.env 에 BACKUP_PASSPHRASE를 넣고 따로 적어 둔 뒤: $ME start" "$ME start"; fi
}
fact_disk() {
  local mb
  mb=$(($(free_disk_kb) / 1024))
  if [ $mb -lt 1024 ]; then item disk fail "Only $mb MB of disk are free" "디스크가 $mb MB만 남았습니다" "Delete files you do not need. Unused Docker images: docker image prune" "필요 없는 파일을 지우세요. 안 쓰는 Docker 이미지 지우기: docker image prune" "docker image prune"
  elif [ $mb -lt 3072 ]; then item disk warn "$mb MB of disk are free; an update needs 3 GB" "디스크가 $mb MB 남았습니다. 업데이트에는 3 GB가 필요합니다" "Delete files you do not need. Unused Docker images: docker image prune" "필요 없는 파일을 지우세요. 안 쓰는 Docker 이미지 지우기: docker image prune" "docker image prune"
  else item disk ok "$((mb / 1024)) GB of disk are free" "디스크가 $((mb / 1024)) GB 남았습니다"; fi
}
fact_memory() {
  local mem
  mem="$(docker info --format '{{.MemTotal}}' 2>/dev/null)" || return 0
  case "$mem" in '' | *[!0-9]*) return 0 ;; esac
  if [ "$mem" -lt "$MIN_MEMORY" ]; then item memory warn "Docker has $((mem / 1048576)) MB of memory; 1 GB is needed" "Docker가 쓸 수 있는 메모리가 $((mem / 1048576)) MB입니다. 1 GB가 필요합니다" "Use a larger server, or raise it in Docker Desktop: Settings > Resources" "더 큰 서버를 쓰거나 Docker Desktop의 Settings > Resources에서 늘리세요"
  else item memory ok "Docker has $((mem / 1048576)) MB of memory" "Docker가 쓸 수 있는 메모리는 $((mem / 1048576)) MB입니다"; fi
}
fact_ports() { # only while the program that should hold the port is not running
  local p list holder
  case "$(mode)" in local) list="$(env_get INKLING_PORT)"; list="${list##*:}"; holder=app ;; server) list='80 443'; holder=caddy ;; *) return 0 ;; esac
  if [ -z "$(dc ps -q $holder 2>/dev/null)" ]; then
    for p in $list; do
      if port_busy "$p"; then
        item ports fail "Port $p is taken by another program" "포트 $p 을(를) 다른 프로그램이 쓰고 있습니다" "Find it and stop it: sudo ss -ltnp 'sport = :$p' (macOS: lsof -iTCP:$p -sTCP:LISTEN)" "찾아서 끄세요: sudo ss -ltnp 'sport = :$p' (macOS: lsof -iTCP:$p -sTCP:LISTEN)" "sudo ss -ltnp 'sport = :$p'"
        return 0
      fi
    done
  fi
  item ports ok "Ports are fine: $list" "포트에 문제가 없습니다: $list"
}
fact_domain() {
  local d rc=0
  [ "$(mode)" = server ] || return 0
  d="$(env_get DOMAIN)"
  check_domain "$d" || rc=$?
  case $rc in
    0) item domain ok "$d leads to this server" "$d 이(가) 이 서버를 가리킵니다" ;;
    3) item domain warn "Could not check where $d leads" "$d 이(가) 어디를 가리키는지 확인하지 못했습니다" ;;
    2) item domain fail "$d has no address" "$d 에 주소가 없습니다" "At your domain provider add an A record with this server's address" "도메인 업체에서 이 서버의 주소로 A 레코드를 만드세요" ;;
    *) item domain fail "$d leads to $D_AT, this server is $D_OWN" "$d 은(는) $D_AT 을(를) 가리키고 이 서버는 $D_OWN 입니다" "At your domain provider change the A record to this server (fine as it is if a proxy such as Cloudflare stands in between)" "도메인 업체에서 A 레코드를 이 서버로 바꾸세요(Cloudflare 같은 프록시를 거치면 그대로 두어도 됩니다)" ;;
  esac
}
fact_certificate() {
  local url host rc=0
  case "$(mode)" in server | tunnel) ;; *) return 0 ;; esac
  url="$(address)"; host="${url#https://}"
  curl -sS --max-time 15 -o /dev/null "$url/api/health" 2>/dev/null || rc=$?
  if [ $rc = 0 ]; then
    if command -v openssl >/dev/null 2>&1 && ! openssl s_client -connect "$host:443" -servername "$host" </dev/null 2>/dev/null | openssl x509 -noout -checkend 1209600 >/dev/null 2>&1; then
      item certificate warn "The certificate of $host ends within two weeks; it should have been renewed" "$host 의 인증서가 2주 안에 끝납니다. 이미 새로 받았어야 합니다" "See why: $ME logs caddy (or tunnel)" "이유 보기: $ME logs caddy (또는 tunnel)" "$ME logs $([ "$(mode)" = server ] && echo caddy || echo tunnel)"
    else item certificate ok "$url answers and its certificate is good" "$url 이(가) 답하고 인증서도 정상입니다"; fi
  else
    case $rc in
      35 | 51 | 58 | 60) item certificate fail "The certificate of $host is not good" "$host 의 인증서에 문제가 있습니다" "Ports 80 and 443 must be open to the internet. Then see: $ME logs caddy" "인터넷에서 80과 443 포트로 들어올 수 있어야 합니다. 그다음 보기: $ME logs caddy" "$ME logs caddy" ;;
      *) item certificate fail "$url does not answer from this machine" "이 컴퓨터에서 $url 이(가) 열리지 않습니다" "Open ports 80 and 443 in the firewall of your server provider (some home routers cannot reach their own address: try from a phone)" "서버 업체의 방화벽에서 80과 443 포트를 여세요(집 공유기는 자기 주소로 못 들어가기도 하니 휴대폰으로도 확인하세요)" ;;
    esac
  fi
}
fact_tunnel() {
  local reason
  [ "$(mode)" = tunnel ] || return 0
  if tunnel_ready; then item tunnel ok "The tunnel is open" "터널이 열려 있습니다"
  else
    reason="$(tunnel_reason)" || reason=''
    item tunnel fail "The tunnel is not open${reason:+: $reason}" "터널이 열리지 않았습니다${reason:+: $reason}" "Try again: $ME tunnel on    Its log: $ME logs tunnel" "다시 열기: $ME tunnel on    기록: $ME logs tunnel" "$ME tunnel on"
  fi
}
begin_items() { OUT=text; ITEMS=''; FAILED=0; WORRIES=0; if [ "${1:-}" = --json ]; then OUT=json; elif [ $# -gt 0 ]; then die "Unknown option: $1" "모르는 옵션입니다: $1"; fi; }

cmd_status() {
  begin_items "$@"
  if [ "$OUT" = json ]; then
    if fact_docker; then V_NOW="$(current_version)"; fact_version; fact_update; fact_app; fact_address; fact_backup; fi
    finish_items status
    return $FAILED
  fi
  need_docker
  local up line b
  V_NOW="$(current_version)"
  newest_release 5
  line="Inkling $V_NOW"
  if [ "$NEWEST" != unknown ] && newer "$NEWEST" "$V_NOW"; then line="$line ($(say "$NEWEST is out" "$NEWEST 나옴"))"
  elif [ "$NEWEST" != unknown ]; then line="$line ($(say newest 최신))"; fi
  echo "$line"
  up=0
  if in_app /api/health/ready >/dev/null; then up=1; fi
  if [ $up = 1 ]; then say "Address: $(address)" "주소: $(address)"
  elif [ -n "$(dc ps -q app 2>/dev/null)" ]; then say "Address: $(address), but it does not answer; look with $ME doctor" "주소: $(address), 그런데 답하지 않습니다. 확인: $ME doctor"
  else say "Stopped (address when it runs: $(address))" "꺼져 있습니다 (켜면 주소는 $(address))"; fi
  if ! read_backup; then b="$(say 'the backup service is off' '백업 서비스가 꺼져 있음')"
  elif [ -z "$B_AT" ]; then b="$(say 'none yet' '아직 없음')"
  else b="$B_AT ($(ago "$B_HOURS"))"; fi
  if [ -n "$B_FAIL" ]; then b="$b; $(say 'the last try failed' '마지막 시도는 실패')"; fi
  say "Last backup: $b" "마지막 백업: $b"
  APP_UP=$up
  [ $up = 1 ]
}

cmd_doctor() {
  begin_items "$@"
  if fact_docker; then
    V_NOW="$(current_version)"
    fact_settings; fact_version; fact_update; fact_app; fact_account; fact_address; fact_ports; fact_domain; fact_certificate; fact_tunnel
    fact_backup; fact_passphrase; fact_disk; fact_memory
  fi
  finish_items doctor
  if [ "$OUT" = text ]; then
    echo
    if [ $WORRIES = 0 ]; then say "No problems found." "문제가 없습니다."
    else say "$WORRIES to look at. Nothing was changed." "살펴볼 것 ${WORRIES}개. 아무것도 바꾸지 않았습니다."; fi
  fi
  return $FAILED
}

# --- update --------------------------------------------------------------------------------------------------
place_files() { # FOLDER: its files take the place of ours, each by a rename, so nothing reads half a file
  local file rc=0
  while read -r _ file; do
    if ! { mkdir -p "$(dirname "$file")" && cp -p "$1/$file" "$file.new" && mv -f "$file.new" "$file"; }; then
      rm -f "$file.new"
      rc=1
    fi
  done <"$1/deploy/files.sha256"
  if [ $rc = 0 ]; then cp -p "$1/deploy/files.sha256" deploy/files.sha256 || rc=1; fi
  return $rc
}
keep_files() { # FOLDER: a copy of our files; says which ones somebody has edited
  local file sum have
  rm -rf "$1"
  mkdir -p "$1/deploy" && cp -p deploy/files.sha256 "$1/deploy/files.sha256" || return 1
  while read -r sum file; do
    [ -f "$file" ] || continue
    mkdir -p "$1/$(dirname "$file")" && cp -p "$file" "$1/$file" || return 1
    have="$( (sha256sum "$file" 2>/dev/null || shasum -a 256 "$file") | cut -d' ' -f1)"
    if [ "$have" != "$sum" ]; then say "You changed $file. The new release replaces it; your version is kept as $1/$file." "$file 을(를) 고치셨네요. 새 버전의 것으로 바뀌고, 고친 것은 $1/$file 에 남습니다."; fi
  done <deploy/files.sha256
}
restart_changed() { # FOLDER with the files before: these two read their mounted files only when they start
  local s=''
  if ! diff -r "$1/deploy/backup" deploy/backup >/dev/null 2>&1; then s=backup; fi
  if [ "$(mode)" = server ] && ! cmp -s "$1/deploy/Caddyfile" deploy/Caddyfile; then s="$s caddy"; fi
  # shellcheck disable=SC2086
  if [ -n "$s" ]; then dc restart $s >/dev/null 2>&1 || true; fi
}

previous() { sed -n "s/^$1=//p" .previous/info 2>/dev/null || true; } # version, set; done once the new release has come up

cmd_update() {
  local want='' now check=0 set rc=0 old
  while [ $# -gt 0 ]; do
    case "$1" in
      --check) check=1 ;;
      --version) [ $# -ge 2 ] || die "--version needs a value." "--version 뒤에 값이 필요합니다."; want="${2#v}"; shift ;;
      *) die "Unknown option: $1" "모르는 옵션입니다: $1" ;;
    esac
    shift
  done
  need_installed
  need_docker
  now="$(current_version)"
  old="$(previous version)"
  if [ -n "$(previous done)" ]; then old=''; fi # what follows is about an update that did not get to its end
  if [ -n "$old" ] && [ "$old" != "$now" ] && [ $check = 0 ] && ! in_app /api/health/ready >/dev/null; then
    die "The update from $old to $now has not come up yet. Go back first, with the backup made before it: $ME rollback    If $now did work and is only stopped, start it: $ME start" \
      "$old 에서 $now (으)로 올린 업데이트가 아직 켜지지 않았습니다. 그 전에 받은 백업으로 먼저 되돌리세요: $ME rollback    $now 이(가) 잘 되다가 꺼 둔 것이라면 켜세요: $ME start"
  fi
  if [ -z "$want" ]; then
    newest_release 20
    want="$NEWEST"
    [ "$want" != unknown ] || die "Cannot look up the newest release at $REPO_URL. Check the internet connection." "$REPO_URL 에서 최신 버전을 확인하지 못했습니다. 인터넷 연결을 확인하세요."
  fi
  valid_version "$want" || die "Not a release: $want" "버전 모양이 아닙니다: $want"
  if [ "$want" = "$now" ] || ! newer "$want" "$now"; then
    if [ "$want" != "$now" ]; then die "$want is older than $now. Inkling does not go back to an older release; the notes would have to come from a backup." "$want 은(는) $now 보다 오래된 버전입니다. 옛 버전으로는 내려가지 않습니다. 그러려면 노트를 백업에서 되돌려야 합니다."; fi
    say "Inkling $now is the newest release." "Inkling $now 이(가) 최신 버전입니다."
    return
  fi
  say "Installed: $now    New: $want" "지금 버전: $now    새 버전: $want"
  say "What is new: $REPO_URL/releases/tag/v$want" "바뀐 것: $REPO_URL/releases/tag/v$want"
  if [ $check = 1 ]; then return; fi
  if [ "$(free_disk_kb)" -lt $((2 * 1024 * 1024)) ]; then die "Less than 2 GB of disk are free. Make room first; unused Docker images: docker image prune" "디스크가 2 GB도 안 남았습니다. 먼저 비우세요. 안 쓰는 Docker 이미지 지우기: docker image prune"; fi
  if [ "$YES" = 0 ]; then
    has_tty || die "There is no terminal to ask on. Add --yes." "질문할 터미널이 없습니다. --yes를 붙이세요."
    confirm "Back up and update now? Inkling is away for about a minute." "백업하고 업데이트할까요? 1분쯤 접속이 끊깁니다." || return 0
  fi

  INKLING_LANG="$UI" bash deploy/install.sh --fetch "$want" "$ROOT/.download" || exit 1
  say "Downloading Inkling $want." "Inkling $want 을(를) 받습니다."
  if ! INKLING_VERSION="$want" dc pull app; then
    rm -rf .download
    die "The download failed, so nothing was updated. Inkling $now is as it was. Try again later: $ME update" "받지 못해서 업데이트하지 않았습니다. Inkling $now 은(는) 그대로입니다. 나중에 다시 하세요: $ME update"
  fi
  # Last before the change, so that as little as possible is written after it
  say "Backing up." "백업합니다."
  # The backup needs its service and the database, also when Inkling is stopped.
  if ! up backup >/dev/null || ! bash deploy/backup.sh; then
    rm -rf .download
    die "The backup failed, so nothing was updated. Inkling $now is as it was. See why: $ME logs backup" "백업에 실패해서 업데이트하지 않았습니다. Inkling $now 은(는) 그대로입니다. 이유 보기: $ME logs backup"
  fi
  set="$(dc exec -T backup bash /scripts/restore-helper.sh latest </dev/null | tr -d '\r')"

  # `old` is the release we are on when an earlier update was cut off while it replaced the files: .previous has the
  # real old ones, and what lies here is a mixture that must not take their place.
  if { [ "$old" != "$now" ] && ! keep_files .previous; } || ! printf 'version=%s\nset=%s\n' "$now" "$set" >.previous/info.new || ! mv -f .previous/info.new .previous/info; then
    rm -rf .download
    die "The present files could not be kept (is the disk full?), so nothing was updated. Inkling $now is as it was." "지금 파일을 따로 두지 못해서(디스크가 가득 찼나요?) 업데이트하지 않았습니다. Inkling $now 은(는) 그대로입니다."
  fi
  if ! place_files .download || ! (env_set INKLING_VERSION "$want"); then
    place_files .previous || true
    rm -rf .download
    die "The new files could not be written (is the disk full?), so nothing was updated. Inkling $now runs as it was. Make room, then: $ME update" "새 파일을 쓰지 못해서(디스크가 가득 찼나요?) 업데이트하지 않았습니다. Inkling $now 은(는) 그대로 돌고 있습니다. 디스크를 비운 뒤: $ME update"
  fi
  rm -rf .download
  up || rc=1
  if [ $rc = 0 ]; then
    restart_changed .previous
    wait_ready || rc=$?
  fi
  if [ $rc = 0 ]; then
    echo done=1 >>.previous/info || true
    say "Inkling $want is running: $(address)" "Inkling $want 이(가) 켜졌습니다: $(address)"
    say "Open tabs show a notice to reload." "열려 있던 화면에는 새로 고치라는 안내가 뜹니다."
    return
  fi
  if [ $rc = 2 ]; then
    die "Inkling $want is still starting; a large database can take long. Do not stop it. Look again later: $ME status    Its log: $ME logs    If it never comes up: $ME rollback" \
      "Inkling $want 이(가) 아직 켜지는 중입니다. 노트가 많으면 오래 걸립니다. 끄지 말고 나중에 다시 보세요: $ME status    기록: $ME logs    끝내 안 켜지면: $ME rollback"
  fi
  dc logs --tail 20 app >&2 || true
  dc stop app >/dev/null 2>&1 || true
  warn "Inkling $want did not start; the end of its log is above. It is stopped. Your notes are safe in backup $set." \
    "Inkling $want 이(가) 켜지지 않았습니다. 기록의 끝부분이 위에 있습니다. 지금은 꺼 두었고, 노트는 백업 $set 에 있습니다."
  die "Go back to $now with that backup: $ME rollback" "그 백업으로 $now (으)로 되돌리기: $ME rollback"
}

cmd_rollback() {
  local old set now a=''
  need_installed
  need_docker
  [ -f .previous/info ] || die "There is no update to undo." "되돌릴 업데이트가 없습니다."
  old="$(previous version)"
  set="$(previous set)"
  now="$(env_get INKLING_VERSION)"
  { valid_version "$old" && [ -n "$set" ]; } || die "$ROOT/.previous/info is damaged." "$ROOT/.previous/info 이(가) 깨져 있습니다."
  up backup >/dev/null || die "The backup service does not start. See why: $ME logs backup" "백업 서비스가 켜지지 않습니다. 이유 보기: $ME logs backup"
  dc exec -T backup bash /scripts/restore-helper.sh manifest "$set" >/dev/null </dev/null || die "Backup $set is gone. Nothing was changed. See what there is: $ME backup list" "백업 $set 이(가) 없습니다. 아무것도 바꾸지 않았습니다. 있는 것 보기: $ME backup list"
  say "Going back from $now to $old with backup $set. Everything written since that backup is lost." \
    "$now 에서 $old (으)로, 백업 $set 의 노트로 되돌립니다. 그 백업 뒤에 쓴 것은 사라집니다."
  if [ "$YES" = 1 ]; then a=--yes
  elif has_tty; then confirm "Go back?" "되돌릴까요?" || return 0; a=--yes
  else die "There is no terminal to ask on. Add --yes." "질문할 터미널이 없습니다. --yes를 붙이세요."; fi
  # The database first, with the app stopped; only then the old release, so that it never meets a newer database.
  dc stop app
  bash deploy/restore.sh $a "$set" || die "The backup could not be put back; the reason is above. Inkling stays stopped and still is $now. Try again: $ME rollback" \
    "백업을 되돌리지 못했습니다. 이유는 위에 있습니다. Inkling은 꺼진 채 $now 그대로입니다. 다시 하기: $ME rollback"
  keep_files .undone >/dev/null || true # only to see what changed
  place_files .previous || die "The old files could not be written (is the disk full?). Inkling stays stopped. Make room, then again: $ME rollback" \
    "옛 파일을 쓰지 못했습니다(디스크가 가득 찼나요?). Inkling은 꺼져 있습니다. 디스크를 비운 뒤 다시 하세요: $ME rollback"
  env_set INKLING_VERSION "$old"
  start_and_wait
  restart_changed .undone
  rm -rf .previous .undone
  say "Inkling $old is running again: $(address)" "Inkling $old 이(가) 다시 켜졌습니다: $(address)"
}

# --- tunnel --------------------------------------------------------------------------------------------------
tunnel_ready() { dc exec -T tunnel wget -qO- -T 3 http://127.0.0.1:9002/readyz >/dev/null 2>&1 </dev/null; }
tunnel_reason() { dc logs --no-log-prefix tunnel-check 2>/dev/null | sed -n 's/^\[tunnel\] not opened: //p' | tail -n 1; }
with_files() { # REMOVE ADD: COMPOSE_FILE with one overlay swapped and the others left
  env_get COMPOSE_FILE | awk -v rm="$1" -v add="$2" 'BEGIN { RS = "[:\n]" } $0 != "" && $0 != rm && $0 != add && $0 !~ /compose\.tunnel-cloudflare/ { out = out (out == "" ? "" : ":") $0 } END { print out ":" add }'
}
to_local() { # no --remove-orphans: that would take whatever else runs under this project's name
  if [ "$(mode)" = tunnel ]; then dc rm -sf tunnel tunnel-check >/dev/null 2>&1 || true; fi
  env_set COMPOSE_FILE "$(with_files deploy/compose.tunnel.yaml compose.local.yaml)" PUBLIC_URL "$(local_url)" TS_AUTHKEY ''
}
tunnel_failed() { # EN KO: back to this computer only, so that the notes stay within reach
  to_local
  up >/dev/null 2>&1 || true
  die "$1 Inkling is back at $(local_url), on this computer only. Try again: $ME tunnel on" "$2 Inkling은 다시 $(local_url) 에서 이 컴퓨터에서만 열립니다. 다시 하기: $ME tunnel on"
}
tunnel_stopped() { # Ctrl-C or a closed window
  trap '' INT TERM HUP
  echo
  tunnel_failed "Stopped." "멈췄습니다."
}
cmd_tunnel() {
  local addr="${INKLING_TUNNEL_URL:-}" key="$OPT_AUTHKEY" end opened link
  need_installed
  need_docker
  case "${1:-}" in
    on) ;;
    off)
      [ "$(mode)" = tunnel ] || { say "The tunnel is not on." "터널이 켜져 있지 않습니다."; return; }
      to_local
      up || die "Docker could not restart Inkling (the reason is above)." "Docker가 Inkling을 다시 켜지 못했습니다(이유는 위에 있습니다)."
      wait_ready || die "Inkling does not answer yet. Look with: $ME doctor" "Inkling이 아직 답하지 않습니다. 확인: $ME doctor"
      say "The tunnel is closed. Inkling is at $(local_url), on this computer only. AI connections made through the tunnel have to be made again." \
        "터널을 닫았습니다. Inkling은 $(local_url) 에서 이 컴퓨터에서만 열립니다. 터널 주소로 연결한 AI는 다시 연결해야 합니다."
      return ;;
    *) die "Use: $ME tunnel on    or    $ME tunnel off" "이렇게 쓰세요: $ME tunnel on    또는    $ME tunnel off" ;;
  esac
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --address) [ $# -ge 2 ] || die "--address needs a value." "--address 뒤에 값이 필요합니다."; addr="$2"; shift ;;
      *) die "Unknown option: $1. The key is never an option: it is asked for, or taken from TS_AUTHKEY." "모르는 옵션입니다: $1. 키는 옵션으로 받지 않습니다. 물어보거나 TS_AUTHKEY에서 읽습니다." ;;
    esac
    shift
  done
  case "$(mode)" in
    server) die "This server already has an address: $(address)" "이 서버에는 이미 주소가 있습니다: $(address)" ;;
    tunnel)
      if tunnel_ready; then say "The tunnel is already open: $(address)" "터널이 이미 열려 있습니다: $(address)"; return; fi ;;
    local) ;;
    *) die "The files in COMPOSE_FILE are not the installer's; see $DOCS_URL/OPERATIONS.html, section 21." "COMPOSE_FILE의 파일이 설치 스크립트의 것이 아닙니다. $DOCS_URL/OPERATIONS.ko.html 의 21번을 보세요." ;;
  esac

  # An account first: until there is one the server waits for its administrator, and that must not happen in public.
  in_app /api/health/ready >/dev/null || start_and_wait
  if ! account_there; then
    link="$(setup_link)" || link=''
    say "First create your account, then the tunnel opens. The link:" "먼저 계정을 만들어야 터널이 열립니다. 링크:"
    echo "   $link"
    has_tty || die "Then run: $ME tunnel on" "그다음 실행하세요: $ME tunnel on"
    say "Waiting for it here. (Ctrl-C stops waiting; later: $ME tunnel on)" "여기서 기다립니다. (Ctrl-C를 누르면 그만 기다립니다. 나중에 하기: $ME tunnel on)"
    until account_there; do sleep "${INKLING_POLL:-3}"; done
  fi

  if has_tty && { [ -z "$addr" ] || [ -z "$key" ]; }; then
    echo
    say "In the Tailscale console, https://login.tailscale.com/admin :" "Tailscale 콘솔 https://login.tailscale.com/admin 에서:"
    say "  DNS: turn on MagicDNS and HTTPS Certificates, and copy the tailnet name (....ts.net)" "  DNS: MagicDNS와 HTTPS Certificates를 켜고 tailnet 이름(....ts.net)을 복사합니다"
    say "  Access controls: choose Add Funnel to policy" "  Access controls: Add Funnel to policy를 고릅니다"
    say "  Settings > Keys: make an auth key (one-off, not ephemeral, no tag)" "  Settings > Keys: 인증 키를 만듭니다(일회용, ephemeral 아님, 태그 없음)"
  fi
  while :; do
    if [ -z "$addr" ]; then
      has_tty || die "Give the address with --address and the key in TS_AUTHKEY." "주소는 --address로, 키는 TS_AUTHKEY로 주세요."
      ask "Tailnet name or address (....ts.net):" "tailnet 이름이나 주소 (....ts.net):" || exit 1
      addr="$REPLY"
    fi
    addr="$(clean_host "$addr")"
    case "$addr" in *.*.*.ts.net) ;; *.ts.net) addr="inkling.$addr" ;; esac
    case "$addr" in *.*.ts.net) if valid_host "$addr"; then break; fi ;; esac
    has_tty || die "Not a tailnet address: $addr" "tailnet 주소 모양이 아닙니다: $addr"
    say "It has to end in .ts.net. For a domain at Cloudflare see $DOCS_URL/OPERATIONS.html, section 21." ".ts.net으로 끝나야 합니다. Cloudflare의 도메인을 쓰려면 $DOCS_URL/OPERATIONS.ko.html 의 21번을 보세요."
    addr=''
  done
  if [ -z "$key" ] && has_tty; then
    ask_secret "Auth key (not shown; empty if this computer was opened before):" "인증 키 (화면에 보이지 않습니다. 전에 연 적이 있으면 비워 두세요):"
    key="$(printf '%s' "$REPLY" | tr -d '[:space:]')"
  fi
  case "$key" in *[!A-Za-z0-9_-]*) die "That is not an auth key." "인증 키 모양이 아닙니다." ;; esac

  say "Opening https://$addr" "https://$addr 을(를) 엽니다."
  # From here until the tunnel is open the key is in .env: whatever ends this takes it out again.
  trap tunnel_stopped INT TERM HUP
  env_set PUBLIC_URL "https://$addr" TUNNEL_NAME "${addr%%.*}" TS_AUTHKEY "$key" COMPOSE_FILE "$(with_files compose.local.yaml deploy/compose.tunnel.yaml)"
  key=''
  if ! dc pull --policy missing; then tunnel_failed "The download failed." "받지 못했습니다."; fi
  if ! up; then
    link="$(tunnel_reason)" || link=''
    tunnel_failed "The tunnel did not open${link:+: $link}." "터널이 열리지 않았습니다${link:+: $link}."
  fi
  end=$(($(date +%s) + ${INKLING_WAIT_PUBLIC:-120}))
  until tunnel_ready; do
    if [ "$(date +%s)" -ge "$end" ]; then
      dc logs --tail 15 --no-log-prefix tunnel >&2 || true
      tunnel_failed "Tailscale did not let this computer in; its log is above. The key may be used up." "Tailscale이 이 컴퓨터를 받아 주지 않았습니다. 기록은 위에 있습니다. 이미 쓴 키일 수 있습니다."
    fi
    sleep "${INKLING_POLL:-3}"
  done
  env_set TS_AUTHKEY '' # used once; the login now lives in the tunnel-state volume
  trap - INT TERM HUP
  opened="$(dc exec -T tunnel tailscale funnel status 2>/dev/null </dev/null | grep -Eo 'https://[a-z0-9.-]+\.ts\.net' | head -n 1)" || opened=''
  if [ -n "$opened" ] && [ "$opened" != "https://$addr" ]; then
    tunnel_failed "Tailscale gave the address $opened, not https://$addr (is there an older machine of that name in the console?)." "Tailscale이 준 주소는 https://$addr 이(가) 아니라 $opened 입니다(콘솔에 같은 이름의 옛 컴퓨터가 있나요?)."
  fi
  if ! wait_public "https://$addr" 90; then
    warn "https://$addr does not answer from here yet. The first certificate can take some minutes; try it from a phone without Wi-Fi." \
      "https://$addr 이(가) 아직 여기서 열리지 않습니다. 첫 인증서에 몇 분 걸리기도 합니다. 와이파이를 끈 휴대폰으로 열어 보세요."
  fi
  echo
  say "Open to others: https://$addr (use it on this computer too)" "밖에서도 열립니다: https://$addr (이 컴퓨터에서도 이 주소를 쓰세요)"
  say "It works while this computer is on. New people need a signup key from the Admin page." "이 컴퓨터가 켜져 있는 동안 열립니다. 새로 오는 사람은 관리자 페이지에서 만든 가입 키가 필요합니다."
  say "In the console choose Machines > Disable key expiry for this machine, or it closes after 180 days." "콘솔의 Machines에서 이 컴퓨터에 Disable key expiry를 고르세요. 안 그러면 180일 뒤에 닫힙니다."
  say "Connect an AI:" "AI 연결:"
  echo "   claude mcp add --transport http inkling https://$addr/mcp"
}

# --- the rest ------------------------------------------------------------------------------------------------
cmd_backup() {
  local id
  need_docker
  case "${1:-}" in
    '')
      bash deploy/backup.sh || die "The backup failed. See why: $ME logs backup" "백업에 실패했습니다. 이유 보기: $ME logs backup"
      say "Backed up. It is on the same disk as the notes; copy it elsewhere with: $ME backup copy FOLDER" "백업했습니다. 노트와 같은 디스크에 있으니 다른 곳에도 복사하세요: $ME backup copy 폴더" ;;
    copy)
      [ -n "${2:-}" ] || die "Say where to: $ME backup copy FOLDER" "어디로 복사할지 적으세요: $ME backup copy 폴더"
      id="$(dc exec -T backup bash /scripts/restore-helper.sh latest </dev/null | tr -d '\r')" || id=''
      [ -n "$id" ] || die "There is no backup yet: $ME backup" "아직 백업이 없습니다: $ME backup"
      case "$2" in /*) ;; *) set -- copy "$CALLED_FROM/$2" ;; esac
      bash deploy/backup.sh copy-out "$id" "$2" >/dev/null || die "The copy failed; the reason is above." "복사하지 못했습니다. 이유는 위에 있습니다."
      say "Copied to $2/$id. To open it you need the backup passphrase in $ROOT/.env." "$2/$id 에 복사했습니다. 열려면 $ROOT/.env 의 백업 암호가 필요합니다." ;;
    *) bash deploy/backup.sh "$@" ;;
  esac
}
cmd_logs() {
  local a service=0
  need_docker
  for a in "$@"; do case "$a" in -*) ;; *) service=1 ;; esac; done
  if [ $service = 0 ]; then set -- "$@" app; fi
  dc logs --tail 100 "$@"
}
cmd_start() {
  need_installed
  need_docker
  dc pull --policy missing --quiet || die "$(pull_failed en)" "$(pull_failed ko)"
  start_and_wait
  if account_missing; then summary; else say "Inkling is running: $(address)" "Inkling이 켜졌습니다: $(address)"; fi
}
cmd_stop() {
  need_installed
  need_docker
  dc stop
  say "Stopped. The notes stay. Start it again: $ME start" "껐습니다. 노트는 그대로 있습니다. 다시 켜기: $ME start"
}
cmd_link() {
  local to="$HOME/.local/bin/inkling"
  if [ -e "$to" ] || [ -L "$to" ]; then
    [ "$(readlink "$to" 2>/dev/null)" = "$ROOT/deploy/inkling.sh" ] || die "$to already exists and is something else." "$to 이(가) 이미 있고 다른 것입니다."
  else
    mkdir -p "$HOME/.local/bin"
    ln -s "$ROOT/deploy/inkling.sh" "$to"
  fi
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) say "Done: inkling now works from every folder." "됐습니다. 이제 어느 폴더에서나 inkling이라고 치면 됩니다." ;;
    *) say "The link is made, but $HOME/.local/bin is not on your PATH. Add this line to your shell's settings: export PATH=\"\$HOME/.local/bin:\$PATH\"" \
      "링크는 만들었지만 $HOME/.local/bin 이(가) PATH에 없습니다. 셸 설정 파일에 이 줄을 더하세요: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
  esac
}
drop_leftovers() { # PROJECT: containers of the tunnel after it was left without `tunnel off`; only from this folder
  local s id
  for s in tunnel tunnel-check; do
    for id in $(docker ps -aq --filter "label=com.docker.compose.project=$1" --filter "label=com.docker.compose.project.working_dir=$ROOT" --filter "label=com.docker.compose.service=$s"); do
      docker rm -f "$id" >/dev/null || true
    done
  done
}
cmd_uninstall() {
  local data=0 typed='' project s v
  while [ $# -gt 0 ]; do
    case "$1" in
      --data) data=1 ;;
      --confirm) typed="${2:-}"; [ $# -lt 2 ] || shift ;;
      *) die "Unknown option: $1" "모르는 옵션입니다: $1" ;;
    esac
    shift
  done
  need_installed
  need_docker
  project="$(env_get COMPOSE_PROJECT_NAME)"
  [ -n "$project" ] || die "COMPOSE_PROJECT_NAME is missing in .env." ".env에 COMPOSE_PROJECT_NAME이 없습니다."
  if [ $data = 0 ]; then
    if [ "$YES" = 0 ]; then
      has_tty || die "There is no terminal to ask on. Add --yes." "질문할 터미널이 없습니다. --yes를 붙이세요."
      confirm "Remove the containers? The notes, the backups and $ROOT stay." "컨테이너를 지울까요? 노트와 백업, $ROOT 폴더는 남습니다." || return 0
    fi
    drop_leftovers "$project"
    dc down
    say "Removed. The notes and the backups are still in Docker's volumes. Bring Inkling back: $ME start" "지웠습니다. 노트와 백업은 Docker 볼륨에 그대로 있습니다. 다시 쓰기: $ME start"
    say "Delete the notes and the backups too: $ME uninstall --data" "노트와 백업까지 지우기: $ME uninstall --data"
    return
  fi
  say "This deletes every note, every file and every backup of the Inkling called \"$project\" on this machine. It cannot be undone." \
    "이 컴퓨터에 있는 Inkling \"$project\"의 노트, 파일, 백업을 모두 지웁니다. 되돌릴 수 없습니다."
  say "To keep the last backup, copy it out first: $ME backup copy FOLDER" "마지막 백업을 남기려면 먼저 복사하세요: $ME backup copy 폴더"
  if [ -z "$typed" ]; then
    YES=0 # --yes is not enough here
    has_tty || die "Add --confirm $project" "--confirm $project 을(를) 붙이세요."
    ask "Type $project to delete everything:" "모두 지우려면 $project 을(를) 입력하세요:" || exit 1
    typed="$REPLY"
  fi
  [ "$typed" = "$project" ] || die "Not deleted." "지우지 않았습니다."
  drop_leftovers "$project"
  dc down -v
  # Those of the overlays that are not in use now stay behind (the tunnel's login, Caddy's certificates). By name, not by
  # label: something else may have come to run under the same project name.
  for v in $(docker volume ls -q); do
    for s in inkling-db inkling-data inkling-backups inkling-backup-ctl inkling-tunnel-state inkling-rclone-bin caddy-data caddy-config; do
      if [ "$v" = "${project}_$s" ]; then docker volume rm "$v" >/dev/null || true; fi
    done
  done
  if [ "$(readlink "$HOME/.local/bin/inkling" 2>/dev/null)" = "$ROOT/deploy/inkling.sh" ]; then rm -f "$HOME/.local/bin/inkling"; fi
  say "Deleted. $ROOT stays because its .env opens the backups you copied out. Delete the folder yourself when you do not need it." \
    "지웠습니다. $ROOT 폴더는 남겨 두었습니다. 그 안의 .env가 있어야 복사해 둔 백업을 열 수 있습니다. 필요 없으면 직접 지우세요."
}
cmd_help() {
  if [ "$UI" = ko ]; then cat <<'HELP'
inkling                      상태와 메뉴
inkling status [--json]      버전, 주소, 마지막 백업
inkling doctor [--json]      흔한 문제를 찾고 고치는 법을 알려 줍니다
inkling update               백업하고 새 버전으로 (--check 확인만, --version X.Y.Z)
inkling rollback             업데이트가 실패했을 때 되돌리기
inkling backup               지금 백업 (copy 폴더, list)
inkling restore 백업이름     백업으로 되돌리기
inkling logs [-f] [서비스]   기록 (app, db, backup, caddy, tunnel)
inkling start | stop         켜기 | 끄기
inkling tunnel on | off      도메인 없이 밖에서 접속하기
inkling link                 어느 폴더에서나 inkling으로 부르기
inkling uninstall [--data]   지우기 (--data: 노트와 백업까지)
HELP
  else cat <<'HELP'
inkling                      the state and a menu
inkling status [--json]      version, address, last backup
inkling doctor [--json]      looks for common problems and says how to fix them
inkling update               backup, then the new release (--check, --version X.Y.Z)
inkling rollback             go back after a failed update
inkling backup               back up now (copy FOLDER, list)
inkling restore SET          put a backup back
inkling logs [-f] [SERVICE]  the log (app, db, backup, caddy, tunnel)
inkling start | stop
inkling tunnel on | off      an address for others, without a domain
inkling link                 call inkling from every folder
inkling uninstall [--data]   remove it (--data: the notes and backups too)
HELP
  fi
}

# A new process, not `(cmd_…) || true`: there `set -e` would be off, and a step that fails would not stop the next one.
myself() { INKLING_LANG="$UI" bash "$ROOT/deploy/inkling.sh" "$@"; }
cmd_menu() {
  local m
  while :; do
    echo
    APP_UP=0
    cmd_status || true
    if ! [ -t 0 ] || ! [ -t 1 ] || ! has_tty || ! installed; then return 0; fi
    m="$(mode)"
    echo
    say "  1) Update" "  1) 업데이트"
    say "  2) Back up now" "  2) 지금 백업"
    say "  3) Look for problems" "  3) 문제 찾기"
    say "  4) Show the log" "  4) 기록 보기"
    if [ "$APP_UP" = 1 ]; then say "  5) Stop" "  5) 끄기"; else say "  5) Start" "  5) 켜기"; fi
    if [ $m = local ]; then say "  6) Open it to others (tunnel)" "  6) 밖에서도 접속하기 (터널)"; fi
    if [ $m = tunnel ]; then say "  6) Close the tunnel" "  6) 터널 닫기"; fi
    say "  7) Uninstall" "  7) 지우기"
    ask "Number (Enter to leave):" "번호 (그냥 Enter를 누르면 나갑니다):" || return 0
    echo
    # A command that stops with an error leads back to the menu.
    case "$REPLY$m" in
      1*) myself update || true ;;
      2*) myself backup || true ;;
      3*) myself doctor || true ;;
      4*) myself logs || true ;;
      5*) if [ "$APP_UP" = 1 ]; then myself stop || true; else myself start || true; fi ;;
      6local) myself tunnel on || true ;;
      6tunnel) myself tunnel off || true ;;
      7*) myself uninstall; return ;;
      local | server | tunnel | other | [qQ]*) return 0 ;;
      *) say "Choose a number from the list." "목록에 있는 번호를 고르세요." ;;
    esac
    NEWEST=''
  done
}

main() {
  set -euo pipefail
  local self="${BASH_SOURCE[0]}" to cmd='' a args
  while [ -L "$self" ]; do
    to="$(readlink "$self")"
    case "$to" in /*) self="$to" ;; *) self="$(dirname "$self")/$to" ;; esac
  done
  CALLED_FROM="$PWD"
  cd "$(dirname "$self")/.."
  ROOT="$PWD"
  UI=en
  pick_lang
  # Git Bash would turn /scripts/… into a Windows path on its way to docker
  case "$(uname -s)" in MINGW* | MSYS*) export MSYS_NO_PATHCONV=1 ;; esac
  YES=0
  case "${INKLING_YES:-0}" in '' | 0) ;; *) YES=1 ;; esac
  # Taken before the shell's variables of the same names are dropped
  OPT_PORT="${INKLING_PORT:-}"
  OPT_AUTHKEY="${TS_AUTHKEY:-}"
  forget_shell_settings

  # How to call this again, short enough to copy
  if [ "$(command -v inkling 2>/dev/null)" = "$HOME/.local/bin/inkling" ] && [ "$(readlink "$HOME/.local/bin/inkling")" = "$ROOT/deploy/inkling.sh" ]; then ME=inkling
  else
    ME="$ROOT/inkling"
    [ -e "$ME" ] || ME="$ROOT/deploy/inkling.sh"
    # shellcheck disable=SC2088  # printed, not used
    case "$ME" in *[!A-Za-z0-9_./-]*) ME="'$ME'" ;; "$HOME"/*) ME="~/${ME#"$HOME"/}" ;; esac
  fi

  args=()
  for a in "$@"; do
    case "$a" in
      --yes | -y) YES=1 ;;
      *) if [ -z "$cmd" ]; then cmd="$a"; else args+=("$a"); fi ;;
    esac
  done
  set -- ${args[@]+"${args[@]}"}
  case "$cmd" in
    '') cmd_menu ;;
    setup | status | doctor | update | rollback | tunnel | backup | logs | start | stop | link | uninstall) "cmd_$cmd" "$@" ;;
    restore) need_docker; if [ "$YES" = 1 ]; then set -- --yes "$@"; fi; bash deploy/restore.sh "$@" ;;
    help | --help | -h) cmd_help ;;
    login | logout | find | read | edit | append | new | rows | add-rows | history | undo | upload | inbox | changes | ls | tools | call | guide | install-skill | pull | sync)
      die "\"$cmd\" is a command of inklingctl, the tool for the notes: $REPO_URL/blob/main/apps/cli/README.md" "\"$cmd\"은(는) 노트를 다루는 도구 inklingctl의 명령입니다: $REPO_URL/blob/main/apps/cli/README.md" ;;
    *) warn "Unknown command: $cmd" "모르는 명령입니다: $cmd"; cmd_help >&2; exit 2 ;;
  esac
}

main "$@"
exit
