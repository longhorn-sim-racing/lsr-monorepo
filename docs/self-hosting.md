# Self-hosting the site

Since December 2026 the site runs on a club-run Linux host instead of Vercel. Only the Next.js app
moved: Supabase (database, auth, storage, the scheduler's pg_cron), Stripe, Resend, Cloudinary and
the rest are unchanged.

## How it fits together

```
GitHub (push to main) --> "Image" workflow --> ghcr.io/longhorn-sim-racing/lsr-platform:main
                                                        |
                                   pulled every 2 min by lsr-update.timer
                                                        v
Visitors --> Cloudflare --> tunnel container --> app container (Next.js on :3000) --> Supabase
Admins ----> Tailscale (SSH) --> the host
```

- **The host** is any Ubuntu Server 24.04 machine: a VM, a VPS or bare metal. The first one is a
  Hyper-V VM (`lsr-web`) on an officer's always-on mini PC, with 2 vCPUs and a fixed 3 GB
  (sized from a load test; see "Capacity").
- **The site** is one Docker image built by GitHub Actions. The host never builds (`next build`
  needs about 8 GB). It runs with [compose.yaml](../deploy/selfhost/compose.yaml) in `/opt/lsr`.
- **Public traffic** comes through a Cloudflare Tunnel: the `tunnel` container dials out to
  Cloudflare, so the host needs no open ports and its network address stays private.
- **Admin access** is SSH over Tailscale.
- **Nothing on the host is precious.** The data lives in Supabase. The host holds `app.env` and
  `tunnel.env`, and copies of those live with the Technology lead. Losing the host means setting
  up a new one, about an hour of work.

Everything is in [deploy/selfhost](../deploy/selfhost/):

| File | What it is |
|---|---|
| `Dockerfile` | The site's image: standalone Next.js, plus Chromium for Jack's slides |
| `compose.yaml` | The app and the tunnel, with CPU and memory caps |
| `deploy.sh` | Switches images; goes back to the old one if the new one isn't healthy |
| `lsr-update.service`, `.timer` | Run `deploy.sh --if-changed` every 2 minutes |
| `bootstrap.sh` | Turns a fresh Ubuntu 24.04 machine into a host |
| `check-isolation.sh` | Proves the host reaches the internet but nothing private ("Security") |
| `app.env.example`, `tunnel.env.example` | The settings files `/opt/lsr` needs |
| `hyperv/new-vm.ps1` | Makes the capped Ubuntu VM on a Windows Hyper-V host |

## Setting up a host

1. **A machine.** Ubuntu Server 24.04 with at least 2 CPUs, 4 GB of memory and 30 GB of disk, and
   your SSH key for an admin user.
   - On a Windows 10/11 Pro machine, in an elevated PowerShell from `deploy/selfhost/hyperv`:
     `.\new-vm.ps1 -SshKey (Get-Content ~\.ssh\id_ed25519.pub)`. Type `yes` in the VM's console when
     the installer asks. When the VM powers off, run `.\new-vm.ps1 -Finish`. The VM gets its own
     NAT network (`10.99.0.10`) and switch rules that wall it off from the host's network ("Security").
   - On Proxmox, make a VM, or an LXC container with nesting on (Docker needs it). Block the
     host's own network from it with Proxmox's firewall, as the Hyper-V script does.
2. **Bootstrap.** From a checkout of the repo:
   `scp -r deploy/selfhost <user>@<host>:~` then `ssh <user>@<host> 'sudo bash ~/selfhost/bootstrap.sh'`.
   On the Hyper-V VM, go through the host: `scp -o ProxyJump=<host> ...` and `ssh -J <host> lsr@10.99.0.10 ...`.
   It installs Docker and Tailscale and sets up `/opt/lsr`, the update timer, automatic security
   updates (rebooting at 04:30 when one needs it) and a cap on log size.
3. **Tailscale.** With the club tailnet's policy in place ("Security"),
   `sudo tailscale up --ssh --advertise-tags=tag:lsr-host` on the host, and sign in as the club admin.
4. **Check the walls.** `bash ~/selfhost/check-isolation.sh <hypervisor LAN ip>:22 <a personal tailnet ip>:22`
   must say "Isolated."
5. **Settings.** Fill in `/opt/lsr/app.env` (the same values as the old Vercel Production
   environment) and `/opt/lsr/tunnel.env` (see "Cloudflare Tunnel" below). Keep both at mode 600.
6. **Start it.** `/opt/lsr/deploy.sh main`. It pulls the image, starts both containers and waits
   for the health check. The update timer does the same on its own within 2 minutes once both
   files are filled in, so don't fill in `tunnel.env` until you want the host live.
7. **Check slides render.** Open a deck in Admin -> Jack, or use the render check there. If
   Chromium reports "No usable sandbox", see Troubleshooting.

## The image registry

The "Image" workflow pushes to `ghcr.io/longhorn-sim-racing/lsr-platform`. It needs these repository
variables (Settings -> Secrets and variables -> Actions -> Variables), all public values:
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and optionally `NEXT_PUBLIC_SITE_URL`,
`NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET` and `NEXT_PUBLIC_SHOP_ENABLED`.
If one changes, run the workflow again (Actions -> Image -> Run workflow): the values are compiled
into the image.

Make the package public once, after the first push: the org's Packages tab -> lsr-platform ->
Package settings -> Change visibility. The code is public and the image holds no secrets. Hosts
then pull without logging in.

## Cloudflare Tunnel

The domains are registered at Name.com, and their DNS is on Cloudflare (moved from Vercel DNS on
2026-12-03). In Cloudflare Zero Trust -> Networks -> Tunnels there's one tunnel, `lsr-web`. Its
public hostnames, `www.longhornsimracing.org` and `longhornsimracing.org`, both point at
`http://app:3000`. Its token goes in `/opt/lsr/tunnel.env`. A new host uses the same token. Run
only one host at a time, or Cloudflare splits visitors between them.

Zone settings that go with it:
- **SSL/TLS -> Edge Certificates -> Always Use HTTPS** is on.
- **A redirect rule** sends `longhornsimracing.org` to `https://www.longhornsimracing.org` (301), the
  canonical address, so sign-ins and search results don't split between the two.
- **`longhornsimracing.com`** is its own zone with no mail. Its bare and `www` records are proxied
  placeholders (`192.0.2.1`), and a redirect rule sends every request to
  `https://www.longhornsimracing.org` with the path kept.
- **Email records** (Zoho on the root, Resend on `notify`) are DNS only. Check them against Zoho's
  and Resend's dashboards before any DNS move.

## Security

The host runs on hardware someone also uses for other things, so it's built to be a dead end: an
attacker who gets in should find only the site, never the machine under it or the network around it.

| Threat | What stops it | Can root on the host undo it? |
|---|---|---|
| Internet -> site | Only the Cloudflare Tunnel reaches the app; no ports are open on the router or the host | - |
| A bug in the site | The app runs as an unprivileged user in a container with no Linux capabilities, no privilege gain and a read-only filesystem. The Docker socket is never mounted | - |
| Host -> the machine under it | A hypervisor (Hyper-V, Proxmox). No shared folders; Hyper-V's file-copy and key-value services are off | No |
| Host -> that machine's network, other VMs, tailnets | Switch rules outside the VM (`hyperv/new-vm.ps1`): every private, tailnet and link-local range is blocked both ways. Only the public internet is reachable; the hypervisor may open SSH in | No |
| Developers -> anything but the host | The club tailnet's policy (below): maintainers reach the host on SSH, and the host reaches nobody | No |

`check-isolation.sh` proves the network walls from inside the host. Run it after any change to the
VM or its switch, and after a move.

**What's left:**
- **Whoever has root on the host has production.** `app.env` holds the Supabase service key
  (every member's data), Stripe and Resend. Give shell access to one or two maintainers only.
  Everyone else deploys by merging; nobody needs a shell for that.
- **Maintainers:** use a key just for the host, and never forward your SSH agent to it
  (`ForwardAgent` off). A forwarded agent lets someone on the host use your key elsewhere.
- A compromised host can still reach the internet (spam, mining). Its CPU and memory are capped.

### The club tailnet's policy

The club's Tailscale account (signed in with the club admin's GitHub) holds only the host and the
maintainers' devices. Tailscale's default policy lets every device reach every other one, so replace
it (Access controls -> edit the policy file):

```jsonc
{
  // Who may tag a device as the site's host
  "tagOwners": { "tag:lsr-host": ["autogroup:admin"] },
  // Maintainers with a shell on the host: their Tailscale logins, e.g. "someone@github"
  "groups": { "group:lsr-ops": ["CLUB_ADMIN@github"] },
  // Maintainers reach the host's SSH and nothing else. Nothing reaches their devices: the host has
  // no grant of its own, so it can't start a connection to anyone
  "grants": [
    { "src": ["group:lsr-ops"], "dst": ["tag:lsr-host"], "ip": ["tcp:22"] }
  ],
  // Tailscale SSH as the host's admin user; "check" asks the maintainer to sign in again every 12 hours
  "ssh": [
    { "action": "check", "src": ["group:lsr-ops"], "dst": ["tag:lsr-host"], "users": ["lsr"] }
  ]
}
```

### The hypervisor owner's own tailnet

If the machine under the VM is on its owner's personal tailnet, block that path from that side as
well. Then even a host that got out through the machine under it couldn't reach the owner's other
devices. In that tailnet, tag the machine (Machines -> ... -> Edit ACL tags -> `tag:server`) and
make sure no grant has a tagged server as its source, for example:

```jsonc
{
  "tagOwners": { "tag:server": ["autogroup:admin"] },
  // Your own devices reach everything; tagged servers can't start a connection to anything
  "grants": [
    { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] }
  ]
}
```

Keep any rules you already have (SSH, exit nodes, subnet routes) when you add these.

## Day to day

Run these from `/opt/lsr` on the host.

| To | Run |
|---|---|
| Deploy | Merge to main. The host switches within about 2 minutes of the image finishing |
| Pin a build (stops following main) | `./deploy.sh sha-1a2b3c4` (tags are on the package page) |
| Follow main again | `./deploy.sh main` |
| See what's running | `docker compose ps`; the tag is in `.env` |
| Read logs | `docker compose logs -f app` (or `tunnel`) |
| Restart | `docker compose restart app` |
| See update checks | `journalctl -u lsr-update -n 50` |
| Change a setting | Edit `app.env`, then `docker compose up -d` |

When a new image fails its health check, `deploy.sh` puts the previous image back and doesn't try
that image again. The next push to main is picked up as usual. Database migrations still deploy
separately (`.github/workflows/migrate.yml`, [deployment.md](deployment.md)).

## Moving to another machine

1. Set up the new host (above) with the same `app.env` and `tunnel.env`, but don't run `deploy.sh`
   yet.
2. On the old host, run `sudo systemctl disable --now lsr-update.timer` and then
   `docker compose down`. Otherwise the timer starts the site again. Then on the new one, run
   `./deploy.sh main`. The site is down for about a minute, while the new host starts.
3. Remove the old host from the tailnet, and delete its copies of `app.env` and `tunnel.env`.

Nothing else changes: the domain, the cron jobs (GitHub Actions and pg_cron both call the domain)
and webhooks keep working.

## How it differs from Vercel

- **Production is still detected through `VERCEL_ENV`.** `compose.yaml` sets `VERCEL_ENV=production`,
  which turns on the canonical URL, live Stripe keys and the real outside services. `VERCEL` itself
  must stay unset, or the slide renderer looks for `@sparticuz/chromium`.
- **No preview deployments.** CI still builds and tests every PR. Try changes locally
  (`pnpm dev`), or build the image (`docker build -f deploy/selfhost/Dockerfile .`).
- **Vercel Web Analytics and Speed Insights are off**, along with the site-traffic job that read
  them. `layout.tsx` renders their scripts only on Vercel.
- **Database calls take longer.** Supabase is in us-east-2 (Ohio). From Austin each round trip
  takes tens of milliseconds, where Vercel's East Coast functions were close to it. A page that
  runs queries one after another feels it most, so run independent queries in parallel.
- **The 12-function limit no longer applies,** and neither do the `outputFileTracingIncludes` it
  forced. Keep both working until Vercel is fully retired.

## Capacity

Measured with `deploy/selfhost/load-test.sh`: a short read-only load test (Apache Bench) run on the VM
straight against the app, 5 to 50 concurrent users, no failures. Rerun it after changes that
affect speed.

| Page | 12/3, first test (4 vCPUs, no cache) | 12/3, after #241 (2 vCPUs, cached) | Typical response at 5 users |
|---|---|---|---|
| `/` | about 2 req/s | about 14.5 req/s | 2.1 s → 0.34 s |
| `/events` | about 10.5 req/s | about 17 req/s | 0.84 s → 0.29 s |
| `/lone-star-cup` | about 2.5 req/s | about 20 req/s | 1.5 s → 0.25 s |

- **What limits it now:** one CPU core. Next.js renders on one core, and the public data the busy
  pages show is cached (`src/server/cache/public-data.ts`), so most visits make few or no database
  queries. Before the cache, the limit was database round trips to Ohio (about 45 ms each).
- **Memory:** the app idles at about 200-450 MB and peaked at 737 MB under load (no slide renders
  during the test). Ubuntu, Docker and the tunnel add about 700 MB.
- **Sizing:** that's why the VM has 2 vCPUs and a fixed 3 GB, and the app container is capped at 1.5
  CPUs and 2 GB. A runaway app is restarted at its cap instead of starving the VM.
- **Database pool:** `DATABASE_URL` sets `connection_limit=10` (see `app.env.example`). Supabase's
  pooler allows 15 connections per login on the smallest tier.
- **More headroom:** a second copy of the app would use the VM's second core (and allow deploys
  without downtime); caching signed-out HTML at Cloudflare would take most of a traffic burst off the
  VM entirely. Neither is needed at club traffic.
- **More sites:** budget about 1 GB and up to one core per busy site of this size.

## Troubleshooting

- **The site is down but the host is up.** `docker compose ps`: if `app` is unhealthy, read
  `docker compose logs app`; if `tunnel` is restarting, its token is wrong or Cloudflare is down.
  `curl -sI http://127.0.0.1:3000/` on the host tests the app without the tunnel.
- **Slides fail with "No usable sandbox".** The image sets `JACK_CHROME_NO_SANDBOX=1` because
  Chromium's own sandbox needs user namespaces, which Docker's default seccomp filter and Ubuntu's
  AppArmor block. Keep it that way: those blocks protect the kernel from everything in the
  container, while slides render with JavaScript off and only load allowed hosts. If the error
  shows up anyway, the variable got lost (check `docker compose exec app env`). Never loosen
  seccomp or AppArmor to fix it.
- **A setting change didn't take effect.** `docker compose up -d` recreates the container with the
  new `app.env`; `restart` doesn't reread it. `NEXT_PUBLIC_*` values need a new image instead.
- **The disk is filling up.** `docker system df`. `deploy.sh` prunes old images after each switch,
  and the logs are capped.
