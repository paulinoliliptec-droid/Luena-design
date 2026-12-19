"""Criativo 2D para impressão (Luena Design, spec A).

arte raster (Muse, sem texto) → enquadramento na proporção do produto → quantização de cor
→ vectorização (vtracer) → SVG com camadas (fundo, arte por cor, texto em contornos)
→ PNG 300 DPI + SVG + PDF + EPS, em RGB e/ou CMYK (perfil ICC) → pré-verificação.
"""
from __future__ import annotations

import io
import os
import re
import subprocess
import tempfile
from collections import Counter

import vtracer
from PIL import Image, ImageCms

from textpaths import MissingGlyphs, TextLine, line_to_svg

Image.MAX_IMAGE_PIXELS = 400_000_000
DPI = 300
CM_PER_IN = 2.54
DEFAULT_ICC = os.environ.get("CMYK_ICC", "/usr/share/color/icc/ghostscript/default_cmyk.icc")
SVG_WARN_MB = float(os.environ.get("SVG_WARN_MB", "25"))
NS = ('xmlns="http://www.w3.org/2000/svg" '
      'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" '
      'xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"')


def px(cm: float) -> int:
    return round(cm / CM_PER_IN * DPI)


def fit_cover(img: Image.Image, aspect: float) -> Image.Image:
    """Recorta ao centro para a proporção largura/altura do produto."""
    w, h = img.size
    if w / h > aspect:
        nw = round(h * aspect)
        return img.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    nh = round(w / aspect)
    return img.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))


def hex_rgb(h: str):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def quantize(img: Image.Image, colors: int, palette: list[str] | None) -> Image.Image:
    img = img.convert("RGB")
    if palette:
        pal = [c for p in palette[:256] for c in hex_rgb(p)]
        pimg = Image.new("P", (1, 1))
        pimg.putpalette(pal + [0] * (768 - len(pal)))
        return img.quantize(palette=pimg, dither=Image.Dither.NONE).convert("RGB")
    return img.quantize(colors=max(2, min(32, colors)), method=Image.Quantize.MEDIANCUT,
                        dither=Image.Dither.NONE).convert("RGB")


PATH_RE = re.compile(r'<path d="([^"]+)" fill="([^"]+)" transform="translate\(([-\d.]+),([-\d.]+)\)"\s*/>')


def vectorize(img: Image.Image, speckle: int) -> tuple[list[tuple[str, str]], str]:
    """Devolve [(fill, path)] em coordenadas da imagem e a cor dominante (fundo)."""
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, "q.png"), os.path.join(d, "q.svg")
        img.save(src)
        vtracer.convert_image_to_svg_py(src, out, colormode="color", hierarchical="cutout", mode="spline",
                                        filter_speckle=speckle, color_precision=8, layer_difference=6,
                                        corner_threshold=60, length_threshold=4.0, max_iterations=10,
                                        splice_threshold=45, path_precision=2)
        svg = open(out, encoding="utf-8").read()
    # O vtracer devolve variantes quase iguais da mesma cor: alinhar com a paleta quantizada.
    pal = [c for _, c in (img.getcolors(1 << 16) or [])]
    def snap(fill: str) -> str:
        r, g, b = hex_rgb(fill)
        c = min(pal, key=lambda p: (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2) if pal else (r, g, b)
        return "#%02x%02x%02x" % c
    paths = []
    for d_, fill, tx, ty in PATH_RE.findall(svg):
        paths.append((snap(fill), f'<path d="{d_}" transform="translate({tx},{ty})"/>'))
    dominant = Counter(img.getdata()).most_common(1)[0][0]
    return paths, "#%02x%02x%02x" % dominant


def compose_svg(paths, bg: str, art_size, W: int, H: int, wcm: float, hcm: float, texts: list[TextLine]) -> str:
    aw, ah = art_size
    sx, sy = W / aw, H / ah
    by_fill: dict[str, list[str]] = {}
    for fill, p in paths:
        by_fill.setdefault(fill, []).append(p)
    art_layers = []
    for i, (fill, ps) in enumerate(sorted(by_fill.items(), key=lambda kv: -len(kv[1])), 1):
        art_layers.append(f'<g inkscape:groupmode="layer" inkscape:label="arte cor {i} {fill}" id="arte-cor-{i}" fill="{fill}">'
                          + "".join(ps) + "</g>")
    text_layers = [line_to_svg(t, W, H) for t in texts if t.text.strip()]
    return (f'<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<svg {NS} width="{wcm * 10:.1f}mm" height="{hcm * 10:.1f}mm" viewBox="0 0 {W} {H}">'
            f'<g inkscape:groupmode="layer" inkscape:label="fundo" id="fundo"><rect width="{W}" height="{H}" fill="{bg}"/></g>'
            f'<g inkscape:groupmode="layer" inkscape:label="arte" id="arte" transform="scale({sx:.6f},{sy:.6f})">'
            + "".join(art_layers) + "</g>"
            f'<g inkscape:groupmode="layer" inkscape:label="texto" id="texto">' + "".join(text_layers) + "</g></svg>")


def run(cmd: list[str], timeout=600):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(f"{os.path.basename(cmd[0])} falhou: {(r.stderr or r.stdout)[-400:]}")


def to_cmyk_tiff(png_path: str, out: str, icc: str):
    im = Image.open(png_path).convert("RGB")
    srgb = ImageCms.createProfile("sRGB")
    prof = ImageCms.getOpenProfile(icc)
    cm = ImageCms.profileToProfile(im, srgb, prof, renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC,
                                   outputMode="CMYK")
    cm.save(out, format="TIFF", compression="tiff_adobe_deflate", dpi=(DPI, DPI),
            icc_profile=prof.tobytes())


def gs_cmyk(src: str, out: str, device: str, icc: str):
    run(["gs", "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", f"-sDEVICE={device}",
         "-sColorConversionStrategy=CMYK", "-sProcessColorModel=DeviceCMYK",
         f"-sOutputICCProfile={icc}", "-dAutoRotatePages=/None", f"-sOutputFile={out}", src])


def text_check(svg: str, texts: list[TextLine]) -> list[str]:
    """Compara o texto pedido com o que ficou no vector (atributo data-text)."""
    import html
    got = [html.unescape(t) for t in re.findall(r'data-text="([^"]*)"', svg)]
    want = [t.text.strip() for t in texts if t.text.strip()]
    return [] if got == want else [f"texto diferente: pedido {want}, vector {got}"]


def build(job: dict, workdir: str) -> dict:
    """job: art_bytes, width_cm, height_cm, color_mode (rgb|cmyk|ambos), colors, palette, texts, base_name, icc"""
    wcm, hcm = float(job["width_cm"]), float(job["height_cm"])
    W, H = px(wcm), px(hcm)
    mode = job.get("color_mode", "ambos")
    icc = job.get("icc") or DEFAULT_ICC
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", job.get("base_name") or "criativo").strip("-")
    texts = [TextLine(**{k: v for k, v in t.items() if k in TextLine.__dataclass_fields__}) for t in job.get("texts", [])]

    art = Image.open(io.BytesIO(job["art_bytes"])).convert("RGB")
    art = fit_cover(art, wcm / hcm)
    if max(art.size) > 1600:
        art.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    colors = int(job.get("colors") or 8)
    q = quantize(art, colors, job.get("palette"))

    warnings, speckle = [], 6
    for attempt in range(3):
        paths, bg = vectorize(q, speckle)
        try:
            svg = compose_svg(paths, bg, q.size, W, H, wcm, hcm, texts)
        except MissingGlyphs as e:
            raise ValueError(f"A fonte escolhida não tem estes caracteres: {e}. Escolha outra fonte.")
        mb = len(svg.encode()) / 1e6
        if mb <= SVG_WARN_MB or attempt == 2:
            break
        warnings.append(f"SVG com {mb:.0f} MB: a reduzir pormenor (manchas < {speckle * 2} px)")
        speckle *= 2
        if attempt == 1 and colors > 4:
            colors -= 2
            q = quantize(art, colors, job.get("palette"))

    files: dict[str, str] = {}
    p = lambda name: os.path.join(workdir, name)
    open(p(f"{base}.svg"), "w", encoding="utf-8").write(svg)
    files["svg"] = p(f"{base}.svg")

    png = p(f"{base}_RGB.png")
    run(["inkscape", files["svg"], "--export-type=png", f"--export-filename={png}",
         f"--export-width={W}", f"--export-height={H}", f"--export-dpi={DPI}", "--export-background-opacity=1"])
    with Image.open(png) as im:
        im.convert("RGB").save(png, dpi=(DPI, DPI), optimize=True)
        prev = im.convert("RGB")
        prev.thumbnail((1200, 1200))
        prev.save(p(f"{base}_preview.jpg"), quality=85)
        rendered = im.size
    files["preview"] = p(f"{base}_preview.jpg")

    pdf_rgb, eps_rgb = p(f"{base}_RGB.pdf"), p(f"{base}_RGB.eps")
    run(["inkscape", files["svg"], "--export-type=pdf", f"--export-filename={pdf_rgb}"])
    run(["inkscape", files["svg"], "--export-type=eps", f"--export-filename={eps_rgb}"])

    if mode in ("rgb", "ambos"):
        files.update(png_rgb=png, pdf_rgb=pdf_rgb, eps_rgb=eps_rgb)
    if mode in ("cmyk", "ambos"):
        tif = p(f"{base}_CMYK.tif")
        to_cmyk_tiff(png, tif, icc)
        pdf_c, eps_c = p(f"{base}_CMYK.pdf"), p(f"{base}_CMYK.eps")
        gs_cmyk(pdf_rgb, pdf_c, "pdfwrite", icc)
        gs_cmyk(eps_rgb, eps_c, "eps2write", icc)
        files.update(tif_cmyk=tif, pdf_cmyk=pdf_c, eps_cmyk=eps_c)

    n_colors = len({f for f, _ in paths}) + len({t.color.lower() for t in texts if t.text.strip()})
    dpi_ok = rendered[0] >= W and rendered[1] >= H
    text_issues = text_check(svg, texts)
    sizes = {k: round(os.path.getsize(v) / 1e6, 2) for k, v in files.items()}
    big = [k for k, mbv in sizes.items() if mbv > 48]
    preflight = {
        "dpi": DPI, "px": [W, H], "cm": [wcm, hcm], "dpi_ok": dpi_ok,
        "colors": n_colors, "svg_mb": sizes.get("svg"), "sizes_mb": sizes,
        "text_ok": not text_issues, "warnings": warnings + text_issues
        + ([f"ficheiros acima de 48 MB (não sobem): {', '.join(big)}"] if big else [])
        + ([] if not texts else []),
        "raster_in_svg": "<image" in svg,
        "icc": os.path.basename(icc) if mode != "rgb" else None,
    }
    preflight["ok"] = dpi_ok and not text_issues and not big and not preflight["raster_in_svg"]
    return {"files": files, "preflight": preflight}
