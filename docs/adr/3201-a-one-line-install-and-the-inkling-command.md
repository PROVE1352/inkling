# 3201. A one-line install and the `inkling` command

- Status: Accepted
- Date: 2026-12-31

## Context
Installing took Git, a checkout, an `.env` filled in by hand and compose commands with the right `-f` files; updating took five commands in the right order, and
forgetting the backup is the mistake that cannot be undone. `deploy/local.sh` made the first try easy, but it is a trial: no backups, and no way on to a server.

## Decision
- `curl … /install.sh | bash` (Windows: `irm … /install.ps1 | iex`) needs Docker and nothing else. The site serves `deploy/install.sh` and `deploy/install.ps1`; both are short enough to
  read first. They ask GitHub for the newest release, download the files listed in `deploy/files.sha256` **from that release's tag**, check every checksum, and hand over to
  `deploy/inkling.sh setup` (`inkling.ps1`) of that release, which holds everything else.
- **One question**: this computer, a server with a domain, or this computer with a tunnel. Enter is this computer. Passwords, keys, the backup passphrase, the port, language and time zone are made or read from the system.
  Without a terminal nothing is asked: `--yes` or `--domain` is required, so that a script never gets a guess.
- **Checks before the start**: Docker and Compose 2.24, memory, disk, ports 80 and 443, and that the domain leads here. Each problem is one line with what to do. The public address of the server comes from
  `checkip.amazonaws.com`, because behind a cloud's NAT the machine does not know it; the message says so.
- **Afterwards one command, `inkling`**: status, update, backup, logs, start, stop, tunnel, doctor, uninstall, and a numbered menu without arguments. It calls `docker compose` and the existing `deploy/*.sh`; `.env` names the compose files, so plain
  `docker compose …` in the folder acts on the same stack.
- **`update`** downloads and checks the new files, pulls the image, takes a backup (last, so that little is written after it), and only then replaces files, `INKLING_VERSION` and the container. Until then a failure leaves the running server untouched. When the new release does not start, it is stopped and
  the old one is **not** started: its migrations may have run, and an older release does not know the newer schema. `inkling rollback` puts back the backup of before the update, then the old files and image, in this order.
- **What is already there is not touched**: a checkout, a folder with something else, an `.env` without our mark. Volumes named `*_inkling-db` or `*_nodian-db` stop the install, because an empty second Inkling next to the first looks like lost notes. So does anything else under our project name: compose would take its containers for ours.
- **`uninstall`** removes containers. `--data` also deletes our volumes, by name and never by label, and takes the project's name, typed; `--yes` is not enough. `.env` stays: it opens the backups that were copied out.
- **Secrets** are only in `.env` (0600). The passphrase is shown once, while there is no account. `.env` is the only copy: it is replaced by a rename, after the new file was read back and is complete, whatever a full disk does. The tunnel key is typed without echo or taken from `TS_AUTHKEY`, never an option, and is emptied after its one use.
- **The setup link** comes from the app's log, which also holds addresses that strangers asked for. Only the line the server prints itself, with this server's address, counts.
- The scripts never use sudo, never install Docker and never change a firewall. They say what to do.
- The name: `inklingctl` handles notes over the network, on any machine; `inkling` handles the server, on its machine. `inkling` answers the commands of the other tool with its name.

## Alternatives
- **The archive GitHub makes for a tag**: the whole repository with its pictures and a film, and its checksum is not promised to stay the same. The listed files are a few hundred KB.
- **An asset attached to each release**: one more step to forget at every release. A tag always has its files.
- **Checksums inside `install.sh`**: the site would have to be published again with each release. The list comes from the same place as the files, so it catches broken and mixed downloads, not a taken-over repository. Whoever wants more reads the script and gives `--version`.
- **A container that manages the others**: it needs the Docker socket, which is root on the machine.
- **`local.sh` for the first choice**: it has no backups and its `.env` belongs to a checkout. It stays for those.
- **A question for each setting**: everything is in `.env` afterwards.

## Consequences
- `deploy/files.sha256` has to be written again whenever one of its files changes (`node scripts/deploy-files.mjs --write`); a test fails otherwise.
- The one line works from the first release that has the list. Older ones are refused with a message.
- Windows does this computer and the tunnel. A server means Linux; putting a backup back needs WSL or Git Bash (`deploy/restore.sh`).
- `docker compose` 2.24 is the lower limit, as it was for the overlays.
- Tests: `install.test.ts` runs the scripts against a made-up docker and curl; the `docker` job of `ci.yml` installs the image it has just built, for real.
