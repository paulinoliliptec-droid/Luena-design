"""Serviço Cloud Run «luena-criativo-2d».

POST /render (Authorization: Bearer <token OIDC da Vercel do projecto luena-design>) com:
  {jobId, artUrl, widthCm, heightCm, colorMode, colors, palette, texts, baseName,
   uploads: {svg|preview|png_rgb|pdf_rgb|eps_rgb|tif_cmyk|pdf_cmyk|eps_cmyk: signedUploadUrl},
   callbackUrl, callbackToken}
Responde 202 logo e trabalha em segundo plano (CPU sempre atribuída no Cloud Run).
No fim envia ao callbackUrl {jobId, ok, uploaded:[chaves], preflight, error} com
Authorization: Bearer <callbackToken> (código aleatório de cada trabalho, guardado pelo portal).
Sem segredos guardados: a entrada é verificada pelo OIDC da Vercel e o Supabase só
é usado através de URLs assinados que o portal lhe passa.
"""
from __future__ import annotations

import os
import tempfile
import threading
import traceback

import requests
import jwt
from flask import Flask, jsonify, request

from render import build

app = Flask(__name__)
OIDC_ISSUER = os.environ.get("VERCEL_OIDC_ISSUER", "https://oidc.vercel.com/liliptech")
OIDC_AUDIENCE = os.environ.get("VERCEL_OIDC_AUDIENCE", "https://vercel.com/liliptech")
OIDC_PROJECT_ID = os.environ.get("VERCEL_PROJECT_ID", "prj_27m7i2NrMBsT6HcOyAFdQwua2Dbo")
OIDC_ENVS = set(os.environ.get("VERCEL_ENVIRONMENTS", "production,preview").split(","))
_jwks = jwt.PyJWKClient(f"{OIDC_ISSUER}/.well-known/jwks", cache_keys=True, lifespan=3600)
MIME = {"svg": "image/svg+xml", "preview": "image/jpeg", "png_rgb": "image/png", "pdf_rgb": "application/pdf",
        "eps_rgb": "application/postscript", "tif_cmyk": "image/tiff", "pdf_cmyk": "application/pdf",
        "eps_cmyk": "application/postscript"}
_busy = threading.Semaphore(int(os.environ.get("MAX_PARALLEL", "1")))


def authorised() -> bool:
    """Só o projecto luena-design na Vercel (token OIDC assinado pela Vercel)."""
    token = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    if not token:
        return False
    try:
        key = _jwks.get_signing_key_from_jwt(token)
        c = jwt.decode(token, key.key, algorithms=["RS256"], audience=OIDC_AUDIENCE, issuer=OIDC_ISSUER,
                       options={"require": ["exp", "iat", "iss", "aud"]})
    except Exception:  # noqa: BLE001
        return False
    return c.get("project_id") == OIDC_PROJECT_ID and c.get("environment") in OIDC_ENVS


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/render")
def render():
    if not authorised():
        return jsonify(error="unauthorised"), 401
    job = request.get_json(force=True, silent=True) or {}
    for k in ("jobId", "artUrl", "widthCm", "heightCm", "uploads", "callbackUrl", "callbackToken"):
        if k not in job:
            return jsonify(error=f"missing {k}"), 400
    threading.Thread(target=work, args=(job,), daemon=False).start()
    return jsonify(accepted=True, jobId=job["jobId"]), 202


def callback(job: dict, body: dict):
    try:
        requests.post(job["callbackUrl"], json={"jobId": job["jobId"], **body}, timeout=30,
                      headers={"Authorization": f"Bearer {job['callbackToken']}"})
    except Exception:  # o portal tem um vigilante para trabalhos parados
        traceback.print_exc()


def work(job: dict):
    with _busy, tempfile.TemporaryDirectory() as d:
        try:
            r = requests.get(job["artUrl"], timeout=60)
            r.raise_for_status()
            out = build({"art_bytes": r.content, "width_cm": job["widthCm"], "height_cm": job["heightCm"],
                         "color_mode": job.get("colorMode", "ambos"), "colors": job.get("colors", 8),
                         "palette": job.get("palette") or None, "texts": job.get("texts") or [],
                         "base_name": job.get("baseName")}, d)
            uploaded, failed = [], []
            for key, path in out["files"].items():
                url = (job.get("uploads") or {}).get(key)
                if not url:
                    continue
                with open(path, "rb") as fh:
                    u = requests.put(url, data=fh, timeout=300,
                                     headers={"Content-Type": MIME.get(key, "application/octet-stream"), "x-upsert": "true"})
                (uploaded if u.ok else failed).append(key if u.ok else f"{key}: HTTP {u.status_code} {u.text[:120]}")
            pf = out["preflight"]
            if failed:
                pf["warnings"] = pf.get("warnings", []) + [f"falhou o envio: {x}" for x in failed]
            callback(job, {"ok": not failed, "uploaded": uploaded, "preflight": pf,
                           "error": None if not failed else "Alguns ficheiros não foram guardados."})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            callback(job, {"ok": False, "uploaded": [], "preflight": None, "error": str(e)[:500]})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8080")))
