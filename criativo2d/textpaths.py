"""Texto → contornos vectoriais (paths), sem depender do modelo de imagem.

Cada linha de texto é composta com uma fonte OFL e convertida em <path> fechados:
recto, em arco (por cima ou por baixo) ou vertical. A ortografia é exactamente a do
pedido: o texto original fica no atributo data-text do grupo, para verificação.
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass, field

from fontTools.misc.transform import Transform
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

FONT_DIR = os.path.join(os.path.dirname(__file__), "fonts")
FONTS = {
    "blackops": "BlackOpsOne-Regular.ttf",   # stencil militar
    "stardos": "StardosStencil-Bold.ttf",    # stencil clássico
    "anton": "Anton-Regular.ttf",            # condensada, sem serifa
}
_cache: dict[str, TTFont] = {}


def font(name: str) -> TTFont:
    key = name if name in FONTS else "blackops"
    if key not in _cache:
        _cache[key] = TTFont(os.path.join(FONT_DIR, FONTS[key]))
    return _cache[key]


@dataclass
class TextLine:
    text: str
    font: str = "blackops"
    x: float = 0.5            # centro horizontal (fracção da largura)
    y: float = 0.5            # centro vertical / linha de base (fracção da altura)
    height: float = 0.07      # altura das maiúsculas (fracção da altura do painel)
    mode: str = "reto"        # reto | arco | arco_baixo | vertical
    arc_deg: float = 70.0     # abertura do arco (graus), modo arco
    color: str = "#111111"
    max_width: float = 0.9    # largura máxima (fracção); encolhe para caber
    tracking: float = 0.04    # espaço extra entre letras (fracção do em)
    name: str = ""            # nome da camada (opcional)
    extra: dict = field(default_factory=dict)


class MissingGlyphs(ValueError):
    pass


def _glyphs(f: TTFont, text: str):
    cmap = f.getBestCmap()
    missing = sorted({ch for ch in text if ch != " " and ord(ch) not in cmap})
    if missing:
        raise MissingGlyphs("".join(missing))
    hmtx = f["hmtx"]
    out = []
    for ch in text:
        g = cmap.get(ord(ch)) or cmap.get(ord(" "))
        out.append((ch, g, hmtx[g][0]))
    return out


def _cap_height(f: TTFont) -> float:
    os2 = f["OS/2"]
    ch = getattr(os2, "sCapHeight", 0) or 0
    return ch or f["head"].unitsPerEm * 0.7


def _glyph_path(f: TTFont, gname: str, t: Transform) -> str:
    pen = SVGPathPen(f.getGlyphSet())
    f.getGlyphSet()[gname].draw(TransformPen(pen, t))
    return pen.getCommands()


def line_to_svg(line: TextLine, W: float, H: float) -> str:
    """Grupo SVG com a linha em contornos, nas coordenadas do painel W×H."""
    f = font(line.font)
    text = line.text.strip()
    if not text:
        return ""
    gl = _glyphs(f, text)
    upm = f["head"].unitsPerEm
    s = (line.height * H) / _cap_height(f)               # escala unidades → px
    track = line.tracking * upm
    adv = [a + track for _, _, a in gl]
    total = sum(adv) - track
    limit = line.max_width * (H if line.mode == "vertical" else W)
    if line.mode in ("arco", "arco_baixo"):
        limit = line.max_width * W * 0.95
    if total * s > limit:                                # encolhe para caber
        s = limit / total
    cx, cy = line.x * W, line.y * H
    cap = _cap_height(f) * s
    paths = []

    if line.mode in ("arco", "arco_baixo"):
        up = line.mode == "arco"
        arc = math.radians(max(10.0, min(300.0, line.arc_deg)))
        R = (total * s) / arc                            # comprimento do texto = arco
        # centro do círculo: abaixo do texto (arco) ou acima (arco_baixo)
        ox, oy = cx, (cy + R) if up else (cy - R)
        pos = -total / 2
        for (ch, g, a), da in zip(gl, adv):
            mid = (pos + a / 2) * s
            ang = mid / R if up else -mid / R
            gx = ox + R * math.sin(ang) if up else ox - R * math.sin(ang)
            gy = oy - R * math.cos(ang) if up else oy + R * math.cos(ang)
            rot = ang if up else -ang
            # glifo centrado no ponto, linha de base na circunferência (arco_baixo: lido por fora, de pé)
            t = (Transform().translate(gx, gy).rotate(rot if up else -rot)
                 .translate(-a * s / 2, 0 if up else cap).scale(s, -s))
            if ch != " ":
                paths.append(_glyph_path(f, g, t))
            pos += da
    else:
        rot = -math.pi / 2 if line.mode == "vertical" else 0.0
        base = Transform().translate(cx, cy).rotate(rot).translate(-total * s / 2, cap / 2)
        pos = 0.0
        for (ch, g, a), da in zip(gl, adv):
            if ch != " ":
                paths.append(_glyph_path(f, g, base.translate(pos * s, 0).scale(s, -s)))
            pos += da

    label = line.name or f"texto: {text[:40]}"
    d = " ".join(p for p in paths if p)
    esc = (text.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;"))
    lab = label.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")
    return (f'<g inkscape:groupmode="layer" inkscape:label="{lab}" id="{_id(label)}" data-text="{esc}">'
            f'<path d="{d}" fill="{line.color}" fill-rule="nonzero"/></g>')


def _id(s: str) -> str:
    import re
    import unicodedata
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-zA-Z0-9_-]+", "-", s).strip("-")[:60] or "texto"
