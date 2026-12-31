# 3200. A tunnel for a computer at home

- Status: Accepted
- Date: 2026-12-31

## Context
`deploy/local.sh` starts Inkling on a PC, reachable from that PC only. For teammates, and for AI agents that take only a remote MCP
address, it needed a server, a domain and two open ports. Many people have none of these but a computer that is on. The address has to be
https and has to stay the same: `PUBLIC_URL` is the OAuth issuer, the only origin that may write (ADR 1062) and what AI connections point to.

## Decision
- An overlay, `deploy/compose.tunnel.yaml`, in the manner of `compose.caddy.yaml`. `compose.yaml` does not change; without the overlay there is
  no new service, network or setting.
- The tunnel is **Tailscale Funnel**: a fixed `*.ts.net` name with a certificate, no domain needed. Its container serves port 443 and hands
  everything to `http://app:3000` (`deploy/tunnel/serve.json`). It runs in userspace mode: no `/dev/net/tun`, no added capabilities.
- `deploy/compose.tunnel-cloudflare.yaml`, after the first file, replaces the tunnel service with cloudflared and a named tunnel, for
  people whose domain is at Cloudflare.
- **Only the app goes out.** `tunnel` is on a network of its own with `app`; `db` and `backup` are not on it, so even a wrong route set at
  Cloudflare cannot reach them. No host port is published. That is also what makes the trusted-proxy ranges safe: only containers reach the app.
- **The visitor's address** is what limits and bans count. Tailscale's proxy sets `X-Forwarded-For` anew from the connection (`addProxyForwardedHeaders` in
  `ipn/ipnlocal/serve.go`, v1.106.6), Cloudflare appends to what the visitor sent; the walk from the right (`guard.ts`, Fastify's `trustProxy`) is right for both.
  `TRUST_PROXY` is fixed in the overlay, because `false` in an old `.env` would make everybody one address.
- **Sign-up needs a key, whatever `.env` says**, and `NODE_ENV` is production. Read in the code: with those two a fresh server lets nobody in without a key or
  the setup code (about 119 bits, wrong ones count toward the ban). With `SIGNUP_REQUIRE_KEY=0` the first to sign up becomes the administrator.
- **A check runs before the tunnel** (`tunnel-check`): the address can be the tunnel's, `/api/auth/mode` says that sign-up needs a key and that an account exists.
  Otherwise the tunnel does not start and the log says why. It uses the database's image as a shell, so nothing more is downloaded, and it holds no password.
  It works the same on Windows, where a bash script would need WSL.
- **Keys come from `.env` as a Compose secret** and are read from a file (`TS_AUTHKEY=file:…`, `TUNNEL_TOKEN_FILE`): not in `docker inspect`, `docker compose config`,
  a process list or the log. The Tailscale key is used once; the login is in a volume.
- Versions are fixed. Tailscale is BSD-3-Clause, cloudflared Apache-2.0. Both are run as published images; none of their code is in this repository.

## Alternatives
- **Quick tunnels** (`trycloudflare.com`): a new name at each start breaks sign-in, OAuth and AI connections; Cloudflare means them for tests and they carry no server-sent events.
- **Sharing the network of the Tailscale container** (`network_mode: service:…`, the usual example): the app would lose its own name on the network and stop with the tunnel.
- **A bash script that checks and starts**: a second way to start the stack, and plain `docker compose up` would go around it.
- **Leaving the local port open too**: a page opened there may read but not write, since its origin is not `PUBLIC_URL`; and Docker's proxy hides who connects.
- **Changing the server** so that it refuses to run in public without an administrator: the code already keeps strangers out; the check is enough.

## Consequences
- The first account has to be made before the tunnel, on the computer itself. The documentation gives the order.
- `docker compose` without both files takes the app off the tunnel (closed, not open).
- The sign-in screen is open to the internet, the machine's name is in the public certificate logs, and everything stops when the computer sleeps.
- Not tried on a real tunnel when this was written: login, certificate, WebSocket (`/collab`) and long answers through Funnel. Tailscale's proxy is Go's
  `httputil.ReverseProxy`, which passes upgrades and flushes event streams; its documentation does not mention either.
- Nobody bumps the two image versions by itself (Dependabot covers npm and GitHub Actions here).
- Tests: `tunnelOverlay.test.ts`.
