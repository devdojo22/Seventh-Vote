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
# The Django admin's cookies go over https only. COOKIE_SECURE is shared with the auth service (true in production).
_COOKIE_SECURE_VALUES = ("true", "false", "TRUE", "FALSE", "True", "False")  # what the auth service accepts
SESSION_COOKIE_SECURE = env_choice("COOKIE_SECURE", "false", _COOKIE_SECURE_VALUES).lower() == "true"
CSRF_COOKIE_SECURE = SESSION_COOKIE_SECURE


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
    "ai",
    "crawler",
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
        # connect_timeout: fail in 5 seconds instead of hanging when the database doesn't answer.
        "OPTIONS": {"options": "-c search_path=app,public", "connect_timeout": 5},
        # Reuse a connection for up to 60 seconds instead of opening one per request; checked before reuse.
        "CONN_MAX_AGE": 60,
        "CONN_HEALTH_CHECKS": True,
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

# Logs go to the container's output (docker compose logs api). Without this, production errors are logged nowhere.
LOG_LEVEL = env_choice("LOG_LEVEL", "INFO", ("DEBUG", "INFO", "WARNING", "ERROR"))
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
    "filters": {
        "debug_off": {"()": "django.utils.log.RequireDebugFalse"},
        "crashes_only": {"()": "core.logs.CrashesOnly"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "plain"},
        # Emails a crash to ADMINS (see Error emails below), from a background thread; does nothing while ADMINS
        # is empty.
        "error_email": {
            "level": "ERROR",
            "class": "core.logs.BackgroundAdminEmailHandler",
            "filters": ["debug_off", "crashes_only"],
        },
    },
    "root": {"handlers": ["console", "error_email"], "level": LOG_LEVEL},
    "loggers": {
        "django": {"handlers": ["console", "error_email"], "level": LOG_LEVEL, "propagate": False},
        # httpx logs full URLs at INFO, and SerpAPI URLs carry the API key. httpx2 is the Claude client's copy.
        "httpx": {"level": "WARNING"},
        "httpx2": {"level": "WARNING"},
    },
}

# --- Error emails ---
# Crashes are emailed to ERROR_EMAILS (comma-separated; empty = no emails), through Resend's SMTP with the auth
# service's key and sender. The email is a cleaned summary (core.logs.crash_summary), not Django's full report:
# that one carries the request's cookies, query and IP, which Django does not hide.
ADMINS = [(address, address) for address in os.environ.get("ERROR_EMAILS", "").replace(" ", "").split(",") if address]
SERVER_EMAIL = env_str("EMAIL_FROM_ADDRESS", "root@localhost")
EMAIL_SUBJECT_PREFIX = "[Seventh Vote API] "
EMAIL_HOST = "smtp.resend.com"
EMAIL_PORT = 465
EMAIL_USE_SSL = True
EMAIL_HOST_USER = "resend"
EMAIL_HOST_PASSWORD = os.environ.get("RESEND_API_KEY", "")
EMAIL_TIMEOUT = 10  # seconds per email; sent in the background, so no request waits for it

JWT_SECRET = os.environ["JWT_SECRET"]
JWT_ISSUER = os.environ.get("JWT_ISSUER", "seventh-vote-auth")
JWT_AUDIENCE = os.environ.get("JWT_AUDIENCE", "seventh-vote")
AUTH_SERVICE_URL = os.environ.get("AUTH_SERVICE_URL", "http://auth:4000").rstrip("/")

# --- AI simulation ---
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY") or None
LLM_MODEL = env_str("LLM_MODEL", "claude-sonnet-5-5")
LLM_EFFORT = env_choice("LLM_EFFORT", "medium", LLM_EFFORT_LEVELS)
# Output budget for one member's answer, thinking included. Too small and the answer is cut off.
LLM_MAX_TOKENS = env_int("LLM_MAX_TOKENS", 16000, minimum=2048, maximum=64000)
# Shown to users when the AI account is out of credits.
SUPPORT_EMAIL = env_str("SUPPORT_EMAIL", "support@seventhvote.com")

# Local embedding model (fastembed). Its vector size must match the database (checked on load).
EMBEDDING_MODEL = env_str("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5")
EMBEDDING_CACHE_DIR = env_str("EMBEDDING_CACHE_DIR", "/models")

# Dossier pieces retrieved per member and sent to Claude as evidence.
SIMULATION_EVIDENCE_COUNT = env_int("SIMULATION_EVIDENCE_COUNT", 6, minimum=1, maximum=20)
# Skip near-repeat evidence (maximal marginal relevance): pick from the POOL closest pieces. DIVERSITY is the
# weight of closeness to the agenda: 1.0 is the plain search, lower skips more repeats.
SIMULATION_EVIDENCE_MMR = env_choice("SIMULATION_EVIDENCE_MMR", "on", ("on", "off")) == "on"
SIMULATION_EVIDENCE_DIVERSITY = env_float("SIMULATION_EVIDENCE_DIVERSITY", 0.85, minimum=0.0, maximum=1.0)
SIMULATION_EVIDENCE_POOL = env_int("SIMULATION_EVIDENCE_POOL", 20, minimum=1, maximum=100)
# Members whose Claude calls run at the same time in one simulation.
SIMULATION_MAX_WORKERS = env_int("SIMULATION_MAX_WORKERS", 13, minimum=1, maximum=32)
# Time limit for one simulation. Must stay below gunicorn's --timeout (300 in the Dockerfile).
SIMULATION_TIMEOUT_SECONDS = env_int("SIMULATION_TIMEOUT_SECONDS", 270, minimum=30, maximum=280)
# Runs one user may start per hour (new runs and retries), since each one costs Claude calls. Over it: 429.
SIMULATION_RUNS_PER_HOUR = env_int("SIMULATION_RUNS_PER_HOUR", 30, minimum=1, maximum=1000)

# --- Crawler ---
# Where downloaded agendas and minutes are kept (a docker volume).
SOURCE_FILES_DIR = env_str("SOURCE_FILES_DIR", "/data/sources")
# Sent with every request to the city's site. Generic on purpose: it names no person or project.
CRAWLER_USER_AGENT = env_str("CRAWLER_USER_AGENT", "Mozilla/5.0 (compatible; council-records-crawler/1.0)")
# SerpAPI, weekly: Google News per member and meeting videos. Unset = no searches.
SERPAPI_API_KEY = os.environ.get("SERPAPI_API_KEY") or None
