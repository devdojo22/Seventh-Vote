# Runbook: server and gateway

How to keep the server patched and how the gateway (nginx) works. The sign-in service and the API have their own
runbooks (`docs/runbook-auth.md`, `docs/runbook-api.md`).

As in those runbooks, `$PROD` stands for both compose files:

```bash
PROD="-f docker-compose.yml -f docker-compose.prod.yml"
```

## 1. How a request reaches the app

```
browser --HTTPS--> CloudPanel's nginx (the server, port 443) --> 127.0.0.1:8080 gateway container
                                                                   /auth/...  -> auth (4000)
                                                                   /api/...   -> api (8000)
                                                                   the rest   -> the built website
```

- **CloudPanel** (the server's control panel) owns HTTPS: its nginx holds the certificate and forwards to the
  gateway. The certificate (Let's Encrypt) is renewed by CloudPanel itself.
- **The gateway** is the only container reachable from outside, and only through CloudPanel: its port 8080 is
  bound to `127.0.0.1`. The database, auth and the API have no ports open on the server.
- The repository is in `~/Seventh-Vote` on the server.

## 2. Server updates (patching)

CloudPanel runs on Ubuntu or Debian, so updates come from `apt`.

**Security updates every day, by themselves** (set up once):

```bash
sudo apt install unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades      # answer Yes
```

**All updates, once a month**, after a backup (`bash scripts/backup.sh`):

```bash
sudo apt update && sudo apt upgrade
ls /var/run/reboot-required 2>/dev/null && sudo reboot  # only when an update asks for a reboot
```

After a reboot everything starts again by itself: Docker starts on boot, and every service has
`restart: unless-stopped`. Check it a minute later:

```bash
cd ~/Seventh-Vote && docker compose $PROD ps          # db, auth, api, gateway: Up, healthy
```

If Docker itself doesn't start on boot, turn it on once: `sudo systemctl enable docker`.

The app's own packages are checked separately, once a month: the API's Python packages and base image as in the
API runbook §7, and the Node packages on a development machine:

```bash
(cd services/auth && npm audit --omit=dev) ; (cd frontend && npm audit --omit=dev)
```

A finding is fixed by raising that package, running the tests, and deploying (auth runbook §3).

## 3. The gateway

It is nginx with the built website inside (`gateway/Dockerfile`, `gateway/nginx.prod.conf`). It also sends the
website's security headers (`gateway/security-headers.conf`) and its Content Security Policy
(`gateway/csp-policy.conf`), which the browser enforces in production.

```bash
docker compose $PROD up -d --build gateway       # after a change to frontend/ or gateway/: rebuilds the website
docker compose $PROD logs -f --tail=100 gateway  # one line per request
```

Every update of the website is a gateway rebuild. Users get it at once: the page is never cached, and the built
files have new names each time.

Limits worth knowing:

- Uploads: at most 10 MB per request (`client_max_body_size`).
- API requests: at most 300 seconds (`proxy_read_timeout`), the same as the API's own limit.

## 4. Checks

From any computer:

```bash
curl -sI https://<domain>/ | grep -iE 'content-security-policy|x-frame-options|strict-transport'  # each once
curl -s https://<domain>/api/health ; curl -s https://<domain>/auth/health      # {"status":"ok"} twice
echo | openssl s_client -connect <domain>:443 -servername <domain> 2>/dev/null | openssl x509 -noout -enddate
curl -s -m 5 http://<server IP>:8080/ || echo "8080 closed from outside: good"
```

The certificate's end date should always be more than 2 weeks away; if it isn't, CloudPanel's renewal failed
(CloudPanel > the site > SSL/TLS).

## 5. Common problems

**The site shows "502 Bad Gateway".**
The gateway, auth or the API is down. Check `docker compose $PROD ps` and the log of the one that isn't healthy.

**A session stops after 5 minutes with "504 Gateway Time-out".**
The API's 300-second limit. Sessions are cut at `SIMULATION_TIMEOUT_SECONDS` (270) before that, so this means
the API was stuck. Read its log.

**Something on a page doesn't load, and the browser console says "Refused to ... Content Security Policy".**
A new outside address (a font, a script, an image host) isn't in `gateway/csp-policy.conf`. Add it there, only
for what is needed, and rebuild the gateway.

**Some security headers come twice (e.g. two `X-Frame-Options`).**
CloudPanel's site settings (Vhost) add their own copies of headers the gateway already sends. Remove these lines
from the CloudPanel Vhost: `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`. The gateway's values are
the stricter ones.

**The site is down after a server reboot.**
`docker compose $PROD ps`. If nothing runs, Docker didn't start: `sudo systemctl enable --now docker`. If the API
stays unhealthy, read its log: usually migrations to apply (API runbook §3).

**The disk is filling up.**
`df -h` and `docker system df`. Old images from earlier builds are the usual cause:
`docker image prune -f` removes the ones no container uses. Backups are kept 14 days (`KEEP_DAYS` in
`scripts/backup.sh`).
