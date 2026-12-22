import os
from pathlib import Path

from core.env import env_choice, env_float, env_int, env_str

LLM_EFFORT_LEVELS = ("low", "medium", "high", "xhigh", "max")

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = os.environ.get("DJANGO_DEBUG") == "true"
_HEALTHCHECK_HOST = "api"  # the Dockerfile HEALTHCHECK's Host, the service's name on the Docker network
ALLOWED_HOSTS = [h.strip() for h in os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost").split(",") if h.strip()]
if _HEALTHCHECK_HOST not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(_HEALTHCHECK_HOST)
CSRF_TRUSTED_ORIGINS = [o for o in os.environ.get("DJANGO_CSRF_TRUSTED_ORIGINS", "").split(",") if o]


INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "council",
    "simulation",
    "ai",  # M4/03
    "crawler",  # downloads council agendas and minutes from the city's site
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
]

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

STATIC_URL = "/api/static/"

ROOT_URLCONF = "core.urls"
WSGI_APPLICATION = "core.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ["POSTGRES_DB"],
        "USER": os.environ["POSTGRES_USER"],
        "PASSWORD": os.environ["POSTGRES_PASSWORD"],
        "HOST": os.environ.get("POSTGRES_HOST", "db"),
        "PORT": os.environ.get("POSTGRES_PORT", "5432"),
        # connect_timeout: fail within 5 seconds when the database does not answer, instead of hanging.
        "OPTIONS": {"options": "-c search_path=app,public", "connect_timeout": 5},
    }
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "America/New_York"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["core.authentication.AuthServiceJWTAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["core.permissions.IsWorkspaceMember"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "core.exceptions.exception_handler",
}

# Logs go to the container's output (docker compose logs api), one line each with time, level and source. Django's
# own setup prints only with DEBUG on and otherwise emails server errors to ADMINS (none are set), so without this
# a production server error and its traceback were logged nowhere.
LOG_LEVEL = env_choice("LOG_LEVEL", "INFO", ("DEBUG", "INFO", "WARNING", "ERROR"))
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
    "loggers": {
        "django": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
        # httpx logs each request's full URL at INFO, and the crawler's SerpAPI requests carry the API key in theirs.
        # httpx2 (the Claude client's copy) would log a line for every member asked.
        "httpx": {"level": "WARNING"},
        "httpx2": {"level": "WARNING"},
    },
}

JWT_SECRET = os.environ["JWT_SECRET"]
JWT_ISSUER = os.environ.get("JWT_ISSUER", "seventh-vote-auth")
JWT_AUDIENCE = os.environ.get("JWT_AUDIENCE", "seventh-vote")
AUTH_SERVICE_URL = os.environ.get("AUTH_SERVICE_URL", "http://auth:4000").rstrip("/")

# AI simulation. Deployment configuration only; defaults are the values the app was built with. ---
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY") or None
LLM_MODEL = env_str("LLM_MODEL", "claude-sonnet-5-5")
LLM_EFFORT = env_choice("LLM_EFFORT", "medium", LLM_EFFORT_LEVELS)
# Output budget for one member's answer, shared by thinking and the JSON answer; the answer is cut off
# (and the run fails) if it runs out, so it must leave room for thinking at the configured LLM_EFFORT.
LLM_MAX_TOKENS = env_int("LLM_MAX_TOKENS", 16000, minimum=2048, maximum=64000)
# Shown to users when the AI account runs out of credits or reaches its spend limit (ai.llm.failure_reason).
SUPPORT_EMAIL = env_str("SUPPORT_EMAIL", "support@seventhvote.com")

# Local embedding model (fastembed). Its vector size must match ai.models.DossierEmbedding.embedding;
# ai.embeddings checks this when it loads the model.
EMBEDDING_MODEL = env_str("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5")
EMBEDDING_CACHE_DIR = env_str("EMBEDDING_CACHE_DIR", "/models")

# Dossier pieces retrieved per member and sent to Claude as evidence.
SIMULATION_EVIDENCE_COUNT = env_int("SIMULATION_EVIDENCE_COUNT", 6, minimum=1, maximum=20)
# Diversity of those pieces (maximal marginal relevance, ai.retrieval). "off" keeps the plain closest-first
# search. With "on", the pieces are chosen from the SIMULATION_EVIDENCE_POOL closest ones, trading closeness to
# the agenda (weight SIMULATION_EVIDENCE_DIVERSITY) against similarity to pieces already chosen (1 minus it):
# 1.0 is the plain search, lower values skip more near-repeats such as several readings of the same ordinance.
SIMULATION_EVIDENCE_MMR = env_choice("SIMULATION_EVIDENCE_MMR", "on", ("on", "off")) == "on"
SIMULATION_EVIDENCE_DIVERSITY = env_float("SIMULATION_EVIDENCE_DIVERSITY", 0.85, minimum=0.0, maximum=1.0)
SIMULATION_EVIDENCE_POOL = env_int("SIMULATION_EVIDENCE_POOL", 20, minimum=1, maximum=100)
# Members whose Claude calls run at the same time in one simulation.
SIMULATION_MAX_WORKERS = env_int("SIMULATION_MAX_WORKERS", 13, minimum=1, maximum=32)
# Wall-clock budget for one simulation, Claude retries included. Kept below gunicorn's --timeout (300 in
# services/api/Dockerfile): a run that outlives the worker would be killed before it is saved as failed.
SIMULATION_TIMEOUT_SECONDS = env_int("SIMULATION_TIMEOUT_SECONDS", 270, minimum=30, maximum=280)

# Council records crawler (crawler app). ---
# Where downloaded agendas and minutes are kept, one file per content (a docker volume, see docker-compose.yml).
SOURCE_FILES_DIR = env_str("SOURCE_FILES_DIR", "/data/sources")
# Sent with every request to the city's site. Generic on purpose: it names no person or project.
CRAWLER_USER_AGENT = env_str("CRAWLER_USER_AGENT", "Mozilla/5.0 (compatible; council-records-crawler/1.0)")
# SerpAPI, once a week: Google News for each member (crawler/news.py) and council meeting videos with their
# transcripts (crawler/videos.py). Unset = no searches.
SERPAPI_API_KEY = os.environ.get("SERPAPI_API_KEY") or None
