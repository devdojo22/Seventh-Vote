# Runbook: server and gateway

How to keep the server patched and how the gateway (nginx) works. The sign-in service and the API have their own
runbooks (`docs/runbook-auth.md`, `docs/runbook-api.md`). §6 is the staging copy that runs next to production on
the same server.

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

## 6. Staging

Staging is a second, separate copy of the app on the same server, for trying a change before it reaches
production. It shares nothing with production but the server itself and CloudPanel.

|                | Production                              | Staging                                           |
| -------------- | --------------------------------------- | ------------------------------------------------- |
| Address        | `https://platform.seventhvote.com`      | `https://staging.<server IP>.sslip.io` (for now)   |
| Folder         | `~/Seventh-Vote`                        | `~/Seventh-Vote-staging`                          |
| Git branch     | `main`                                  | `qa`                                              |
| Compose project | `seventh-vote`                         | `seventh-vote-staging`                            |
| Gateway port   | `127.0.0.1:8080`                        | `127.0.0.1:8081`                                  |
| Images         | `seventh-vote-api`, `-auth-prod`, `-gateway` | `seventh-vote-staging-api`, `-auth-prod`, `-gateway` |
| Database       | volume `seventh-vote_pgdata`            | volume `seventh-vote-staging_pgdata`              |
| Settings       | its own `.env`                          | its own `.env`: its own passwords and secrets     |
| Data           | the real data                           | a copy of the development database                |
| Anthropic key  | the production key                      | a separate key, never the production one          |
| Crawler        | daily (cron)                            | off: no cron line, `SERPAPI_API_KEY` empty        |
| Backups        | daily (cron), with the backup ping      | only by hand (below)                              |

### How the two are kept apart

`docker-compose.staging.yml` gives staging its own project name, image names and port, and memory limits so it
can't starve production. Staging's `.env` turns it on:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml:docker-compose.staging.yml
COMPOSE_PROJECT_NAME=seventh-vote-staging
```

So inside `~/Seventh-Vote-staging` a plain `docker compose` is staging, and inside `~/Seventh-Vote` it is
production. **The folder decides which one a command touches.** Before any `build`, `up`, `down` or `restore` on
staging, check:

```bash
cd ~/Seventh-Vote-staging && docker compose config | grep '^name:'   # must say: name: seventh-vote-staging
```

Never run `docker compose down -v` in `~/Seventh-Vote`: it deletes production's database.

### How a change gets to production

1. Work on a branch made from `qa`; merge it into `qa` with a pull request.
2. Update staging (below) and test there.
3. When it works, open a pull request from `qa` into `main`, merge it, and update production (auth runbook §3).

An urgent production fix goes the other way: a branch from `main`, a pull request into `main`, then merge `main`
into `qa` so `qa` never falls behind. Never commit straight to `main` or `qa`.

### Update staging

```bash
cd ~/Seventh-Vote-staging
git pull --ff-only origin qa
docker compose config | grep '^name:'          # name: seventh-vote-staging
docker compose build
docker compose up -d
docker compose ps                              # api unhealthy? it has migrations to apply:
#   docker compose exec api python manage.py migrate && docker compose up -d
docker compose restart gateway                 # nginx keeps the old container addresses otherwise
curl -s http://127.0.0.1:8081/api/health ; curl -s http://127.0.0.1:8081/auth/health   # {"status":"ok"} twice
```

### Accounts, emails and AI runs

Staging has the development accounts, and their passwords are the development ones. Emails are real: a sign-in
code, a password reset or an invitation sent from staging reaches the real inbox. AI runs cost money on staging's
own key; `SIMULATION_RUNS_PER_HOUR` is kept low (10) there.

### A backup of staging, by hand

```bash
cd ~/Seventh-Vote-staging
BACKUP_DIR=~/backups/seventh-vote-staging COMPOSE="docker compose" BACKUP_PING_URL= bash scripts/backup.sh
```

The three settings matter: without `BACKUP_DIR` the dump would land among production's backups, without `COMPOSE`
the script would not read staging's compose files, and an empty `BACKUP_PING_URL` keeps staging from reporting
as production's daily backup. For the same reason, a staging line in the crontab must set `BACKUP_PING_URL=` (empty)
itself, because the crontab's own `BACKUP_PING_URL` applies to every line below it.

### Refresh staging's data from development

This replaces everything in staging's database (accounts included) with a copy of the development database.

On the development machine, in the repository folder (in Git Bash first `export MSYS_NO_PATHCONV=1`):

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" -f /tmp/dev-for-staging.dump'
docker compose cp db:/tmp/dev-for-staging.dump ./dev-for-staging.dump
docker compose exec -T db rm /tmp/dev-for-staging.dump
scp dev-for-staging.dump root@<server IP>:/root/
```

On the server, after a staging backup (above):

```bash
cd ~/Seventh-Vote-staging
docker compose config | grep '^name:'          # name: seventh-vote-staging
docker compose stop gateway api auth
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose cp /root/dev-for-staging.dump db:/tmp/dev.dump
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error /tmp/dev.dump'; echo "restore exit=$?"
docker compose exec -T db rm /tmp/dev.dump && rm /root/dev-for-staging.dump
docker compose up -d && docker compose restart gateway
```

`restore exit=0` is the only good result. Compare a few counts with the development database afterwards:

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select (select count(*) from auth.users),(select count(*) from auth.workspaces),(select count(*) from app.simulation_runs)"'
```

### Move staging to its own name (staging.seventhvote.com)

1. In GoDaddy (where seventhvote.com's DNS is), add an `A` record: name `staging`, value the server's IP. Wait until
   `nslookup staging.seventhvote.com` answers with that IP.
2. Add the site and its certificate:

   ```bash
   clpctl site:add:reverse-proxy --domainName=staging.seventhvote.com --reverseProxyUrl='http://127.0.0.1:8081' --siteUser=stagingsv --siteUserPassword="$(openssl rand -hex 16)"
   clpctl lets-encrypt:install:certificate --domainName=staging.seventhvote.com
   ```

3. In `~/Seventh-Vote-staging/.env`, put the new name in `APP_BASE_URL` (`https://staging.seventhvote.com`),
   `DJANGO_ALLOWED_HOSTS` and `DJANGO_CSRF_TRUSTED_ORIGINS`, then:

   ```bash
   cd ~/Seventh-Vote-staging && docker compose up -d --force-recreate api auth && docker compose restart gateway
   ```

4. Check `https://staging.seventhvote.com/api/health`, then remove the old site:
   `clpctl site:delete --domainName=staging.<server IP>.sslip.io`.

### Remove staging completely

```bash
cd ~/Seventh-Vote-staging
docker compose config | grep '^name:'          # name: seventh-vote-staging, or stop here
docker compose down -v                         # staging's containers and its database volume
docker image rm seventh-vote-staging-api seventh-vote-staging-auth-prod seventh-vote-staging-gateway
clpctl site:delete --domainName=staging.<server IP>.sslip.io
cd ~ && rm -rf ~/Seventh-Vote-staging
```

Afterwards production must still answer: `curl -s https://platform.seventhvote.com/api/health`.
