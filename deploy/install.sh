#!/usr/bin/env bash
# Installs Inkling from the files of one release: no Git and no checkout, only Docker (docs/adr/3201-*).
#
#   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
#   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash -s -- --domain notes.example.com --yes
#
# Read it first:  curl -fsSLo install.sh https://prove1352.github.io/inkling/install.sh ; less install.sh ; bash install.sh
#
# What it does:
#   1. looks up the newest release (or takes --version) and downloads its compose files and scripts, listed in
#      deploy/files.sha256 of that release, into ~/inkling; every file must match its checksum
#   2. runs `deploy/inkling.sh setup` from there: one question, a .env with generated secrets, docker compose up
# It never uses sudo, installs nothing else, and changes nothing in a folder that already holds something else.
#
# Options (or the environment variable):
#   --dir DIR          INKLING_DIR      where to put it (default ~/inkling)
#   --version X.Y.Z    INKLING_RELEASE  this release instead of the newest
#   --lang en|ko       INKLING_LANG     language of the messages (default: the system's)
#   --yes              INKLING_YES=1    ask nothing; without --domain that means this computer only
#   --domain NAME      INKLING_DOMAIN   a server with this domain, https through Caddy
#   --port N           INKLING_PORT     port on this computer (default: the first free one from 3000)
#   --name NAME        INKLING_NAME     name of the Docker project (default inkling), for a second install
#   --tunnel           INKLING_TUNNEL=1 this computer, then an address for others (needs a terminal)
#   --skip-checks                       go on although a check found a problem
# INKLING_FILES_URL takes the files from another place (tests, a mirror); with it --version is required.
#
# Everything is inside functions and the last line starts it, so a download that breaks off runs nothing.

REPO_URL=https://github.com/PROVE1352/inkling
DOCS_URL=https://prove1352.github.io/inkling/docs
RAW_URL=https://raw.githubusercontent.com/PROVE1352/inkling
DOCKER_URL=https://docs.docker.com/get-docker/

pick_lang() {
  case "${UI:-}" in en | ko) return ;; esac
  local l="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"
  if [ -z "$l" ] && command -v defaults >/dev/null 2>&1; then l="$(defaults read -g AppleLocale 2>/dev/null).UTF-8"; fi
  case "$l" in ko*[Uu][Tt][Ff]*) UI=ko ;; *) UI=en ;; esac
}
say() { if [ "$UI" = ko ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi; }
die() { say "$@" >&2; exit 1; }

sha256_check() { # reads "sum  path" lines, checks them in the current folder
  if command -v sha256sum >/dev/null 2>&1; then sha256sum -c - >/dev/null 2>&1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 -c - >/dev/null 2>&1
  else return 3; fi
}

get() { # URL FILE
  case "$1" in
    https://*) curl -fsSL --proto '=https' --retry 2 --connect-timeout 15 -o "$2" "$1" ;;
    *) curl -fsSL --connect-timeout 15 -o "$2" "$1" ;;
  esac
}

newest_release() { # the address that /releases/latest leads to ends in /tag/vX.Y.Z
  local at
  at="$(curl -fsSLI --proto '=https' --retry 2 --connect-timeout 15 -o /dev/null -w '%{url_effective}' "$REPO_URL/releases/latest")" || return 1
  at="${at##*/tag/v}"
  valid_version "$at" || return 1
  printf '%s\n' "$at"
}
valid_version() { case "$1" in *[!0-9.]*) return 1 ;; esac; printf '%s\n' "$1" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+'; }

# Downloads one release into an empty folder. Nothing outside it is touched, and it returns only when every file is right.
fetch() { # VERSION FOLDER
  local base="${INKLING_FILES_URL:-$RAW_URL/v$1}" to="$2" sum file n
  rm -rf "$to"
  mkdir -p "$to/deploy" || return 1
  get "$base/deploy/files.sha256" "$to/deploy/files.sha256" || {
    say "Cannot download Inkling $1 from $base. Check the internet connection. Releases before 0.45 cannot be installed this way." \
      "Inkling $1을(를) 받지 못했습니다($base). 인터넷 연결을 확인하세요. 0.45보다 오래된 버전은 이 방법으로 설치할 수 없습니다." >&2
    return 1
  }
  if grep -Evq '^[0-9a-f]{64}  [A-Za-z0-9._][A-Za-z0-9._/-]*$' "$to/deploy/files.sha256" || grep -q '\.\.' "$to/deploy/files.sha256" || [ ! -s "$to/deploy/files.sha256" ]; then
    say "The file list of Inkling $1 is damaged. Run this again." "Inkling $1의 파일 목록이 깨져 있습니다. 다시 실행하세요." >&2
    return 1
  fi
  n="$(grep -c . "$to/deploy/files.sha256")"
  say "Downloading Inkling $1: $n small files from $base" "Inkling $1 받는 중: 작은 파일 ${n}개, $base"
  while read -r sum file; do
    mkdir -p "$to/$(dirname "$file")"
    get "$base/$file" "$to/$file" || {
      say "Download failed: $file. Nothing was changed; run this again." "받기에 실패했습니다: $file. 바뀐 것은 없으니 다시 실행하세요." >&2
      return 1
    }
  done <"$to/deploy/files.sha256"
  (cd "$to" && sha256_check <deploy/files.sha256) || {
    say "The downloaded files do not match their checksums. Nothing was changed; run this again." \
      "받은 파일이 체크섬과 맞지 않습니다. 바뀐 것은 없으니 다시 실행하세요." >&2
    return 1
  }
  find "$to" -name '*.sh' -exec chmod 755 {} +
}

main() {
  set -euo pipefail
  UI="${INKLING_LANG:-}"
  pick_lang
  local dir="${INKLING_DIR:-}" version="${INKLING_RELEASE:-}" rest left file
  rest=(setup)
  if [ "${1:-}" = --fetch ]; then # used by `inkling update`
    fetch "$2" "$3"
    return
  fi
  while [ $# -gt 0 ]; do
    case "$1" in
      --dir | --version | --lang | --domain | --port | --name)
        [ $# -ge 2 ] || die "$1 needs a value." "$1 뒤에 값이 필요합니다."
        case "$1" in
          --dir) dir="$2" ;;
          --version) version="${2#v}" ;;
          --lang) UI="$2"; pick_lang ;;
          *) rest+=("$1" "$2") ;;
        esac
        shift 2 ;;
      --yes | -y | --tunnel | --skip-checks) rest+=("$1"); shift ;;
      *) die "Unknown option: $1. The options are in the first lines of the script: $REPO_URL/blob/main/deploy/install.sh" \
        "모르는 옵션입니다: $1. 옵션은 스크립트 첫머리에 있습니다: $REPO_URL/blob/main/deploy/install.sh" ;;
    esac
  done
  if [ -z "$dir" ]; then dir="${HOME:?}/inkling"; fi
  case "$dir" in /*) ;; *) dir="$PWD/$dir" ;; esac

  command -v curl >/dev/null 2>&1 || die "curl is needed. Install it and run this again." "curl이 필요합니다. 설치한 뒤 다시 실행하세요."
  command -v docker >/dev/null 2>&1 || die "Docker is not installed. Get it from $DOCKER_URL, start it, and run this again." \
    "Docker가 없습니다. $DOCKER_URL 에서 설치하고 켠 뒤 다시 실행하세요."

  # What is in the folder already? Only an empty one, or one this script made, is used.
  if [ -e "$dir/.git" ] && [ -f "$dir/compose.yaml" ]; then
    die "$dir is an Inkling from Git. Nothing was changed. Update it as before (git pull; see $DOCS_URL/OPERATIONS.html, Upgrades), or give another folder with --dir." \
      "$dir 에는 Git으로 받은 Inkling이 있습니다. 아무것도 바꾸지 않았습니다. 쓰던 방법대로 업데이트하거나(git pull, $DOCS_URL/OPERATIONS.ko.html 의 업그레이드), --dir로 다른 폴더를 정하세요."
  elif [ -f "$dir/deploy/files.sha256" ]; then
    if [ -f "$dir/.env" ]; then exec bash "$dir/deploy/inkling.sh" "${rest[@]}"; fi
  elif [ -e "$dir" ]; then
    left="$(ls -A "$dir" 2>/dev/null | grep -vx '.download' || true)"
    if [ ! -d "$dir" ] || [ -n "$left" ]; then
      die "$dir already exists and holds something else. Nothing was changed. Give another folder with --dir." \
        "$dir 이(가) 이미 있고 다른 것이 들어 있습니다. 아무것도 바꾸지 않았습니다. --dir로 다른 폴더를 정하세요."
    fi
  fi

  if [ -z "$version" ]; then
    [ -z "${INKLING_FILES_URL:-}" ] || die "INKLING_FILES_URL needs --version." "INKLING_FILES_URL을 쓰려면 --version이 필요합니다."
    version="$(newest_release)" || die "Cannot reach $REPO_URL to look up the newest release. Check the internet connection, or give one with --version." \
      "최신 버전을 확인하러 $REPO_URL 에 연결하지 못했습니다. 인터넷 연결을 확인하거나 --version으로 버전을 정하세요."
  fi
  valid_version "$version" || die "Not a release: $version (for example 0.45.0)." "버전 모양이 아닙니다: $version (예: 0.45.0)."

  fetch "$version" "$dir/.download" || exit 1
  # The list goes first: a folder with it is known as ours if this stops half-way.
  mkdir -p "$dir/deploy"
  mv -f "$dir/.download/deploy/files.sha256" "$dir/deploy/files.sha256"
  while read -r _ file; do
    mkdir -p "$dir/$(dirname "$file")"
    mv -f "$dir/.download/$file" "$dir/$file"
  done <"$dir/deploy/files.sha256"
  rm -rf "$dir/.download"
  [ -e "$dir/inkling" ] || ln -s deploy/inkling.sh "$dir/inkling"
  export INKLING_LANG="$UI"
  exec bash "$dir/deploy/inkling.sh" "${rest[@]}" --release "$version"
}

# Cut off anywhere, also inside this line, it is not a complete command and nothing runs.
if true; then main "$@"; fi
