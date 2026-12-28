FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
# The crawler reads minutes PDFs: pdftotext/pdftoppm (poppler-utils) for the text and page images, and
# tesseract for scanned pages.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
# The base image's pip can be older than its security fixes (pip-audit, M6).
RUN pip install --no-cache-dir --upgrade "pip>=26.3" && pip install --no-cache-dir -r requirements.txt
ARG EMBEDDING_MODEL=BAAI/bge-small-en-v1.5
ENV EMBEDDING_CACHE_DIR=/models
RUN python -c "from fastembed import TextEmbedding; TextEmbedding('${EMBEDDING_MODEL}', cache_dir='${EMBEDDING_CACHE_DIR}')"
COPY . .
EXPOSE 8000
# Healthy only while the API answers, reaches its database and has no unapplied migrations (/api/health is 503
# otherwise). Python, since the
# slim image has no curl or wget. Host "api": core/settings.py always adds it to ALLOWED_HOSTS (the gateway forwards
# the public host name, so DJANGO_ALLOWED_HOSTS may list only the domain).
# The start period covers the migrations docker-compose runs before the server starts.
HEALTHCHECK --interval=10s --timeout=10s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import urllib.request as r; r.urlopen(r.Request('http://127.0.0.1:8000/api/health', headers={'Host': 'api'}), timeout=9)"]
# One process with 8 threads: a simulation waiting on Claude (up to 270 s) holds one thread, the others keep
# answering. Threads, not more processes, so the embedding model is loaded once.
CMD ["gunicorn", "core.wsgi:application", "--bind", "0.0.0.0:8000", "--timeout", "300", "--threads", "8"]
