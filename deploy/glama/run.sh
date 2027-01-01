#!/bin/sh
# Only for the automatic check of the Glama MCP directory: an empty, throwaway Inkling in one container.
# Nothing is kept: database, account and keys are new on every start. To install Inkling, see README.md.
#
# Starts Postgres, then the built server (it migrates at boot), makes one account and one agent token,
# and becomes an MCP server on stdin/stdout (stdio.mjs). Run as root on Debian with `postgresql`
# installed, after `pnpm --filter @inkling/server build`. stdout carries MCP messages only.
set -eu
umask 077
exec 3>&1 1>&2 # fd 3 = the real stdout, for stdio.mjs; everything else goes to stderr

here=$(cd "$(dirname "$0")" && pwd)
server=$(cd "$here/../../apps/server" && pwd)
dir= pg_pid= app_pid=

say() { echo "[glama] $*"; }
# Server log without the one-time setup code.
show_log() { [ ! -f "$1" ] || tail -n 40 "$1" | sed -E 's/([A-Z0-9]{4}-){5}[A-Z0-9]{4}/***/g'; }
cleanup() {
  code=$?
  trap - EXIT
  [ "$code" -ne 0 ] || code=1 # only reached when stdio.mjs did not take over
  say "start failed"
  if [ -n "$dir" ]; then
    show_log "$dir/pg/log"
    show_log "$dir/server.log"
  fi
  [ -z "$app_pid" ] || kill "$app_pid" 2>/dev/null || true
  [ -z "$pg_pid" ] || kill "$pg_pid" 2>/dev/null || true
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
die() { say "$*"; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root (Postgres itself runs as the postgres user)"
[ -f "$server/dist/index.js" ] || die "apps/server/dist is missing: run pnpm --filter @inkling/server build"
pg_bin=
for d in /usr/lib/postgresql/*/bin; do [ ! -x "$d/initdb" ] || pg_bin=$d; done
[ -n "$pg_bin" ] || die "Postgres is not installed (apt-get install postgresql)"

secret() { node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))' </dev/null; }
free_ports() {
  node -e 'const n=require("net"),l=()=>new Promise(r=>{const s=n.createServer().listen(0,"127.0.0.1",()=>r(s))});
    Promise.all([l(),l()]).then(a=>{console.log(a.map(s=>s.address().port).join(" "));a.forEach(s=>s.close())})' </dev/null
}
ports=$(free_ports)
pg_port=${ports% *} app_port=${ports#* }
pg_password=$(secret)
app_key=$(secret)

dir=$(mktemp -d)
chmod 711 "$dir" # the postgres user passes through to its own folder
install -d -o postgres -g postgres -m 700 "$dir/pg"
mkdir "$dir/data"

# --- Postgres (initdb refuses to run as root) ---
as_postgres() { (cd / && runuser -u postgres -- "$@" 3>&-); }
say "starting Postgres"
printf '%s\n' "$pg_password" >"$dir/pg/password"
chown postgres "$dir/pg/password"
as_postgres "$pg_bin/initdb" -D "$dir/pg/data" -U inkling --pwfile="$dir/pg/password" \
  --auth=scram-sha-256 --encoding=UTF8 --locale=C.UTF-8 --no-sync </dev/null >/dev/null || die "initdb failed"
rm -f "$dir/pg/password"
# fsync off: this data is never meant to survive.
as_postgres "$pg_bin/pg_ctl" -D "$dir/pg/data" -l "$dir/pg/log" -w -t 60 \
  -o "-p $pg_port -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off" \
  start </dev/null >/dev/null || die "Postgres did not start"
pg_pid=$(head -n 1 "$dir/pg/data/postmaster.pid")

# --- Inkling ---
say "starting Inkling"
url=http://127.0.0.1:$app_port
(
  cd "$server"
  export NODE_ENV=production PORT="$app_port" PUBLIC_URL="$url" DATA_DIR="$dir/data" \
    DRIZZLE_DIR="$server/drizzle" APP_SECRET_KEY="$app_key" \
    DATABASE_URL="postgres://inkling:$pg_password@127.0.0.1:$pg_port/postgres"
  unset WEB_DIST # no web app here
  exec node dist/index.js
) </dev/null >"$dir/server.log" 2>&1 3>&- &
app_pid=$!

# The server prints a one-time code for the first account once it listens (docs/adr/2160-*).
setup_code=
tries=0
while [ -z "$setup_code" ]; do
  kill -0 "$app_pid" 2>/dev/null || die "Inkling stopped while starting"
  [ "$tries" -lt 240 ] || die "Inkling was not ready after 2 minutes"
  tries=$((tries + 1))
  sleep 0.5
  setup_code=$(sed -n 's/.*\/setup?code=\([A-Z0-9-]*\).*/\1/p' "$dir/server.log" | head -n 1)
done

# --- One account and one token, through the public API ---
token=$(URL="$url" SETUP_CODE="$setup_code" node --input-type=module - <<'JS'
import { randomBytes } from 'node:crypto'
const post = async (path, body, cookie) => {
  const res = await fetch(process.env.URL + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${await res.text()}`)
  return res
}
try {
  const signup = await post('/api/auth/register', {
    email: 'check@example.com',
    name: 'Directory check',
    password: randomBytes(24).toString('hex'),
    setupCode: process.env.SETUP_CODE,
  })
  const cookie = signup.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  // /mcp takes agent connection tokens (ink_agt_…), not personal API tokens.
  const made = await post('/api/agent-tokens', { name: 'Directory check', expiresInDays: 7, access: 'write', range: { kind: 'all' } }, cookie)
  console.log((await made.json()).secret)
} catch (err) {
  console.error(`[glama] ${err.message}`)
  process.exitCode = 1
}
JS
) || die "could not make the account and its token"
[ -n "$token" ] || die "the server returned no token"

say "ready"
trap - EXIT INT TERM
# stdio.mjs stops these two when stdin closes.
export INKLING_MCP_URL="$url/mcp" INKLING_TOKEN="$token" STOP_PIDS="$app_pid $pg_pid"
exec node "$here/stdio.mjs" 1>&3 3>&-
