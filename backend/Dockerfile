FROM python:3.11-slim

ARG VINA_VERSION=1.2.7
ARG VINA_SHA256=f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    VINA_PATH=/usr/local/bin/vina \
    PORT=8080

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    curl \
    libgcc-s1 \
    libgomp1 \
    libstdc++6 \
    libxrender1 \
    libxext6 \
    libsm6 \
    libglib2.0-0 \
    && curl --fail --location --silent --show-error \
      "https://github.com/forlilab/AutoDock-Vina/releases/download/v${VINA_VERSION}/vina_${VINA_VERSION}_linux_x86_64" \
      --output /usr/local/bin/vina \
    && echo "${VINA_SHA256}  /usr/local/bin/vina" | sha256sum --check --status \
    && chmod 0755 /usr/local/bin/vina \
    && /usr/local/bin/vina --version > /tmp/vina-version.txt 2>&1 \
    && grep -F "AutoDock Vina v${VINA_VERSION}" /tmp/vina-version.txt \
    && rm /tmp/vina-version.txt \
    && apt-get purge -y --auto-remove curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
COPY backend/requirements-backend.txt backend/requirements-backend.txt
RUN pip install --upgrade pip && pip install -r backend/requirements-backend.txt

COPY pipeline ./pipeline
COPY backend ./backend

RUN mkdir -p /app/runs /app/backend_data

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
    CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:'+os.getenv('PORT','8080')+'/api/health',timeout=4)"

CMD ["sh", "-c", "exec uvicorn backend.app:app --host 0.0.0.0 --port ${PORT:-8080}"]
