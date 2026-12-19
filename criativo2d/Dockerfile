FROM python:3.12-slim-bookworm
# Inkscape (PDF/EPS/PNG), Ghostscript (CMYK + perfil ICC por omissão) e fontconfig.
RUN apt-get update && apt-get install -y --no-install-recommends \
      inkscape ghostscript fontconfig ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY fonts ./fonts
COPY *.py ./
ENV PYTHONUNBUFFERED=1 HOME=/tmp
CMD exec gunicorn --bind :$PORT --workers 1 --threads 4 --timeout 0 main:app
