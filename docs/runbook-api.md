# Runbook: API and crawler

How to run, update and fix the API (`services/api`, Django) and the council records crawler inside it. The sign-in
service has its own runbook (`docs/runbook-auth.md`).

All commands run from the repository root on the server. In production, every `docker compose` command takes both
files; this runbook writes that as `$PROD`, like the auth runbook:

```bash
PROD="-f docker-compose.yml -f docker-compose.prod.yml"
docker compose $PROD ps
```

(On the server, `.env` also sets `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml`, so a plain
`docker compose` is production there too.) Locally (development), leave `$PROD` out.

## 1. What it does

- Dossiers: council members, their dossier versions (Draft, In review, Approved) and the review history.
- Rehearsals and sessions: asks Claude how each member would vote on an agenda item, from the evidence in the
  member's approved dossier, then counts the vote on the server (threshold, quorum, pivotal members).
- The crawler: once a day it collects the city's agendas and minutes, reads the votes in the minutes and adds
  them to the dossiers as drafts for a person to approve; it also collects local news and meeting videos (§6). It
  never uses Claude, and it never approves.

It listens on port 8000 inside Docker (gunicorn, 300-second timeout). Users reach it only through the gateway at
`/api/...`. Every request is checked with the auth service (`GET /auth/me`): the API keeps no accounts of its own.
Its data is in the `public` schema of the shared PostgreSQL database. The crawler's downloaded PDFs are in the
`source_files` volume (`/data/sources`).

What it costs: a session asks Claude once per member. With `claude-sonnet-5-5` a 13-member session costs about
$0.16-0.19. The crawler costs nothing in Claude; its weekly search uses SerpAPI (§6).

## 2. Settings

Set in `.env` at the repository root (see `.env.example`). An invalid value stops the API at startup, and its log
names the setting.

| Setting | Required | Production value / notes |
|---|---|---|
| `DJANGO_SECRET_KEY` | yes | 50+ random characters. Secret. |
| `DJANGO_ALLOWED_HOSTS` | yes | The site's domain, e.g. `platform.example.com`. `api` is always added (health check). |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | yes | `https://` + the domain. Needed for the Django admin. |
| `DJANGO_DEBUG` | no | `false`. Never `true` in production: error pages would show settings. |
| `JWT_SECRET` | yes | The same value as the auth service. |
| `JWT_ISSUER`, `JWT_AUDIENCE` | no | Leave unset, or the same values as the auth service. |
| `AUTH_SERVICE_URL` | no | `http://auth:4000` (the default). |
| `ANTHROPIC_API_KEY` | yes, for AI | Claude API key. Secret. Blank: rehearsals and sessions answer 503 `llm_not_configured`. |
| `LLM_MODEL` | no | `claude-sonnet-5-5`. |
| `LLM_EFFORT` | no | `medium`. Higher costs more and takes longer. |
| `LLM_MAX_TOKENS` | no | `16000` per member answer. |
| `SIMULATION_EVIDENCE_COUNT` | no | `6` dossier pieces per member. |
| `SIMULATION_MAX_WORKERS` | no | `13`: members asked at the same time. |
| `SIMULATION_TIMEOUT_SECONDS` | no | `270`. Must stay below gunicorn's 300 seconds. |
| `SERPAPI_API_KEY` | no | SerpAPI key for the weekly news and video search. Secret. Blank: no search. |
| `LOG_LEVEL` | no | `INFO`. `DEBUG` only while investigating. |
| `EMBEDDING_MODEL`, `EMBEDDING_CACHE_DIR` | no | Leave as in `.env.example`: the image is built with this model. |

After changing `.env`, recreate the API so it reads the new values (a plain restart does not):

```bash
docker compose $PROD up -d api
```

## 3. Start, stop, update

```bash
docker compose $PROD up -d --build      # build and start everything
docker compose $PROD ps                 # status: api should be "healthy"
docker compose $PROD restart api        # restart only the API (same settings)
docker compose $PROD stop               # stop everything; data is kept
```

Never run a plain `docker compose up` on the server without `$PROD` (or `COMPOSE_FILE`): it starts the development
stack, with its development web server open to the internet.

To update to a new version:

1. `git pull`, then take a backup (§5). Pulling changes only the code on disk, not the running site.
2. `docker compose $PROD build`: the new images. The site keeps running.
3. Apply the API's migrations (see below). They need the new image, so after the build.
4. `docker compose $PROD up -d`
5. Check `docker compose $PROD ps`: api healthy within about 30 seconds.

**Migrations.** Unlike auth, the API does not apply its own migrations in production. Run them by hand, after the
backup:

```bash
docker compose $PROD run --rm api python manage.py migrate
docker compose $PROD run --rm api python manage.py showmigrations | grep '\[ \]'   # none left = up to date
```

Until they are applied, `/api/health` answers 503, the API stays unhealthy and the gateway does not start, so the
site stays offline rather than half-migrated. To undo a migration, restore the backup taken before it (§5).

## 4. Health, logs and monitoring

```bash
docker compose $PROD ps                                 # "healthy" / "unhealthy"
docker compose $PROD exec api python -c "import urllib.request as r; \
  print(r.urlopen(r.Request('http://127.0.0.1:8000/api/health', headers={'Host': 'api'})).read())"
```

`/api/health` answers `{"status":"ok"}` while the API can reach the database and every migration is applied, and
503 otherwise. Docker checks it every 10 seconds and marks the API unhealthy after 3 failures in a row. From outside:
`https://<domain>/api/health`.

Logs are plain lines (time, level, source, message), with the full traceback of every server error:

```bash
docker compose $PROD logs -f --tail=200 api
docker compose $PROD logs api | grep -E ' (ERROR|WARNING) '
```

Worth knowing:

- `ERROR django.request: Internal Server Error: /api/...` is a bug or an outage. The traceback follows it.
- `health check: unapplied migrations` or `health check: database unreachable` explains an unhealthy API.
- The crawler's web requests are not logged one by one: their addresses carry the SerpAPI key.

What watches the system today:

- `docker compose $PROD ps` shows an unhealthy service, and the gateway waits for a healthy API before it starts.
- Docker brings a service back by itself when it crashes and after a server reboot (`restart: unless-stopped` in
  `docker-compose.prod.yml`). A service stopped by hand with `docker compose $PROD stop` stays stopped.
- The daily backup pings an outside service (`BACKUP_PING_URL`, §5), which emails when a day's backup is missing.
- Every crawl is saved with its log (Django admin, Crawl runs, §6).
- To decide: an outside uptime check that calls `https://<domain>/api/health` and `/auth/health` every few minutes
  and emails when they fail.

## 5. Backup and restore

The API and auth share one PostgreSQL database, so one backup covers both. Two scripts do the work:

- `scripts/backup.sh` (daily, by cron): a compressed dump, checked to be readable, kept 14 days on the server,
  copied off the server when `BACKUP_REMOTE` is set (rclone), and a ping to `BACKUP_PING_URL` when all of it
  worked. The script's top comment has the crontab line.
- `scripts/restore-test.sh FILE`: proves a backup restores. It loads it into a scratch database next to the real
  one, prints each table's row count beside the live one, then drops the scratch copy. It never touches the real
  data. Run it after setting up backups, and then once a month.

```bash
bash scripts/backup.sh                                                       # a backup now
bash scripts/restore-test.sh $HOME/backups/seventh-vote/seventh-vote-YYYY-MM-DD-HHMM.dump
```

To restore for real (this replaces the current data), follow the auth runbook §7: stop `gateway auth api`,
`pg_restore --clean --if-exists`, then `up -d`.

The crawler's downloaded PDFs (`source_files` volume) are not in the backup. They don't need to be: the city
still has them, and their text and votes are in the database.

## 6. The crawler

### The daily crawl

`crawl_council` runs once a day, at 5 PM Pakistan time (12:00 UTC; in New York, 7 AM in winter and 8 AM in
summer), by cron on the server:

```bash
crontab -e
0 12 * * * cd $HOME/Seventh-Vote && docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T api python manage.py crawl_council >> $HOME/crawl.log 2>&1
```

Cron uses the server's clock (`timedatectl` shows its time zone), not the app's New York time. The line above is
for a server on UTC, and Pakistan has no summer time, so it is 5 PM there all year. On Asia/Karachi, use `0 17`.
Don't set it in New York time: that would need `0 7` in winter and `0 8` in summer, changed by hand twice a year.
Running it twice, or at another hour, does no harm: it saves only what is new.

What one run does:

1. Downloads new or changed agendas and minutes from the city's meeting page (it respects the site's robots.txt).
2. Reads the votes in new minutes and adds them to each member's dossier as a **draft**, for a person to check and
   approve in the app (the description of each vote starts "Roll call:"). While that draft is open, later runs add
   to it. Sessions use the votes once the draft is approved. A vote a person already entered is not added again.
   It reads the items of new agendas.
3. Reads the Local Memphis news feed.
4. On Mondays (or with `--search`), and only when `SERPAPI_API_KEY` is set: Google News for each member, and new
   council meeting videos with their transcripts. This uses about 70 of SerpAPI's 250 free searches a month.

Run it by hand:

```bash
docker compose $PROD exec api python manage.py crawl_council                    # what cron runs
docker compose $PROD exec api python manage.py crawl_council --search           # also the weekly search, today
docker compose $PROD exec api python manage.py crawl_council --since 2026-01-01 # only meetings from this date
```

The first run on an empty database reads every meeting from 2024-01-01 and adds about 1,400 votes to the dossiers.
It takes several minutes. Tell the client before the first production run: every member's dossier gets one large
draft to check and approve.

**After each council meeting**, a member who voted gets a draft (Dossiers, status Draft, note "Added by the crawler
from the council minutes"). Check the votes against the minutes linked in each record, then approve.

### What it does not do

- It never guesses. A vote whose roll call doesn't add up, a name it can't match to a member that day, or minutes
  dated another day are left out and marked for a person (below).
- It doesn't get around the city site's bot check. If the site blocks it, that run uses the files it already
  has, and its log says so. To add the missing files by hand, see §8.

### Documents for a person to check

Each run ends with "Done. N documents have a problem for a person to look at". Open the Django admin (§9),
Crawler > Documents, and sort by Problem. Each problem is one sentence. The usual ones:

| Problem | What to do |
|---|---|
| Agenda items not in order or with a gap | Open the city's PDF. If the item is really missing there, nothing to do. |
| Roll call doesn't match the seats that day | Usually an error in the city's minutes. Add the vote by hand in the member's dossier if it matters. |
| Member list changed | A real change of members or chairs. Check the dossiers and council officers. |
| Video without a transcript yet | Nothing: it is tried again on the next search days. |
| Pages out of order, or the wrong file linked | A city error. Tell the city clerk, or add the vote by hand. |

The problem stays on the document as a record: there's nothing to clear.

### Votes in a dossier twice

A vote that a person entered before the crawler ran can come back from the minutes in other words. List the
likely pairs (this changes nothing):

```bash
docker compose $PROD exec api python manage.py find_duplicate_votes
```

For each pair, check the minutes and delete one of the two records in the member's dossier (a new version,
reviewed as usual). Some pairs are two different votes on the same day: leave those.

## 7. Dependency updates

The API's Python packages are pinned to exact versions in `services/api/requirements.txt`. Check them for known
security problems once a month, and after any update:

```bash
docker compose $PROD run --rm --no-deps api sh -c "pip install -q pip-audit && pip-audit -r requirements.txt"
```

"No known vulnerabilities found" is the normal answer. For each finding:

1. Raise that package to the fixed version in `requirements.txt`.
2. Rebuild and run the tests locally: `docker compose build api && docker compose run --rm api python manage.py test`.
3. Run pip-audit again, then deploy as in §3.

The base image (`python:3.12-slim`) gets security fixes too. Rebuild with the newest one once a month:

```bash
docker compose $PROD build --pull api && docker compose $PROD up -d api
```

## 8. Common problems

**A rehearsal or session fails at once with "not configured" (503 `llm_not_configured`).**
`ANTHROPIC_API_KEY` is blank or missing. Set it and recreate the API (§2).

**Sessions fail with "out of AI credits" (503 `ai_credits_exhausted`).**
The Anthropic account is out of credit or has reached its spend limit. Add credit or raise the limit in the
Anthropic Console. Nothing to change on the server.

**A session ends "partial": some members have no answer.**
Claude didn't answer for them in time, or answered something the API couldn't accept. The page shows a Retry
button (`POST /api/simulations/<id>/retry`), which asks only the missing members. If it keeps happening, read the
log (§4).

**A session fails (502 `simulation_failed`) for every member.**
Read the log (§4). The usual causes: Claude's service is down (try again later), or the key was revoked.

**An answer carries a warning such as `habit_quoted` or `no_citations`.**
The answer checks found something to look at. The answer is kept, and the warning tells the reader what to doubt.

**The API is unhealthy, or the site shows 502.**
Read the log (§4). The usual causes:

- unapplied migrations: run them (§3);
- the database is not reachable: check `docker compose $PROD ps db`;
- a missing or invalid setting: the log says which.

**"Bad Request (400)" on every page, or "CSRF verification failed" in the admin.**
The domain is missing from `DJANGO_ALLOWED_HOSTS`, or `https://<domain>` from `DJANGO_CSRF_TRUSTED_ORIGINS`.

**The crawl log says the city's site blocked the download.**
That run used the files already saved. To add new minutes by hand: download the PDFs in a browser, save the
city's meeting page (Ctrl+S, as .html) in the same folder, copy the folder to the server, then:

```bash
docker compose $PROD run --rm -v $HOME/city-files:/in api python manage.py import_files /in
```

The next crawl reads them like files it downloaded itself. Don't try to get around the bot check; ask the city to
allow the server instead.

**The crawl log says "N new votes wait: version vX (draft / in_review) is open".**
Someone's draft of that member's dossier, or a version in review, is open, so the crawler doesn't touch it. Approve,
send back or withdraw that version; the next crawl then adds the votes. Nothing is lost while it waits.

**New votes don't show up in sessions.**
The crawler's draft for that member hasn't been approved yet. Sessions read approved versions only.

**The weekly news search stops finding anything.**
The SerpAPI plan may be out of searches for the month (serpapi.com, Account). It starts again next month.

**A crawl failed.** Django admin, Crawler > Crawl runs: the failed run keeps its log, with the error on the last
line. Fix the cause and run the crawl by hand (§6). A failed run never leaves half a dossier version.

## 9. Admin tasks

**The Django admin** is at `https://<domain>/api/admin/`, with its own accounts (not the app's). Create one:

```bash
docker compose $PROD exec api python manage.py createsuperuser
```

Use it to read crawl runs and documents and to look at data. Change dossiers in the app, not here: the app keeps
the version history and the review steps.

**Re-embed every dossier** (needed only after changing `EMBEDDING_MODEL`; approved versions are embedded on their
own):

```bash
docker compose $PROD exec api python manage.py embed_dossiers
```

**Test the AI on past votes.** `make_test_cases` turns past split votes that the crawler read into test cases
(free). `evaluate_predictions` asks Claude to predict them blind and scores the answers. Each member predicted is
one real Claude call, so check the cost first with `--dry-run`. The commands' top comments show how to use them.

**Check the whole system end to end** after a deployment: sign in with the emailed code, open the council and a
dossier, run a one-member session (about two cents), open it again in the history and sign out:

```bash
E2E_EMAIL=you@example.com bash e2e/run.sh https://<domain>
```

It needs Postman CLI and Node on the machine running it, and an account that can run rehearsals. The session it
runs stays in that workspace's history, titled "End-to-end check: ...".
