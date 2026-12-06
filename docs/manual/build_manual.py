"""Gera o PDF do Manual do Utilizador da Luena Design a partir de manual-luena.md.

Uso:  PYTHONPATH=<pasta com fpdf2 e markdown> python3 build_manual.py [saida.pdf]
Dependências (Python puro): fpdf2==2.8.3, markdown==3.7. Fonte: DejaVu Sans (Linux).
Actualizar o manual = editar manual-luena.md (e o histórico de versões no fim) e voltar a correr este script.
"""
import io
import re
import sys
from datetime import date
from pathlib import Path

import markdown
from fpdf import FPDF, FontFace, TextStyle
from fpdf.enums import XPos, YPos

HERE = Path(__file__).parent
SRC = HERE / "manual-luena.md"
LOGO = HERE / "logo.svg"
FONT_DIR = Path("/usr/share/fonts/truetype/dejavu")

NAVY = (46, 49, 145)
NAVY_DEEP = (29, 31, 102)
CYAN = (38, 169, 224)
YELLOW = (253, 201, 14)
ORANGE = (242, 143, 63)
INK = (22, 24, 56)
BODY = 10  # tamanho da letra do texto
MUTED = (91, 96, 121)

# Emojis não existem na fonte: trocamos por marcas simples.
EMOJI = {"💬": "", "🟢": "", "🔴": "", "💰": "", "🏭": "", "✅": "", "❌": ""}


def logo_for_pdf() -> io.BytesIO:
    """O fpdf2 não desenha gradientes nem texto SVG: troca os gradientes pelas cores sólidas da marca."""
    svg = LOGO.read_text(encoding="utf-8")
    svg = re.sub(r"url\(#Gradiente_sem_nome_39[^)]*\)", "#2b6cb7", svg)  # ciano → azul
    svg = re.sub(r"url\(#Gradiente_sem_nome_30[^)]*\)", "#f7a823", svg)  # amarelo → laranja
    svg = re.sub(r"<text.*?</text>", "", svg, flags=re.S)
    # O fpdf2 ignora as classes CSS do <style>: copia o "fill" de cada classe para os elementos.
    fills: dict[str, str] = {}
    for sel, body in re.findall(r"([^{}]+)\{([^}]*)\}", re.search(r"<style>(.*?)</style>", svg, flags=re.S).group(1)):
        m = re.search(r"fill:\s*([^;]+);", body)
        if m:
            for cls in re.findall(r"\.(cls-\d+)", sel):
                fills[cls] = m.group(1).strip()
    def add_fill(m: re.Match) -> str:
        tag, cls = m.group(0), m.group(1)
        return tag if cls not in fills or " fill=" in tag else tag.replace(f'class="{cls}"', f'class="{cls}" fill="{fills[cls]}"')
    svg = re.sub(r'<[a-z]+[^>]*class="(cls-\d+)"[^>]*>', add_fill, svg)
    return io.BytesIO(svg.encode("utf-8"))


def render_table(pdf: FPDF, table_html: str):
    head = [re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"<th[^>]*>(.*?)</th>", table_html, flags=re.S)]
    rows = [[re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, flags=re.S)]
            for tr in re.findall(r"<tr>(.*?)</tr>", table_html, flags=re.S)]
    rows = [r for r in rows if r]
    widths = {2: (32, 68), 3: (12, 16, 72)}.get(len(head), tuple([100 / max(1, len(head))] * len(head)))
    pdf.ln(2)
    pdf.set_font("DejaVu", "", 9)
    pdf.set_text_color(*INK)
    with pdf.table(col_widths=widths, text_align="LEFT", line_height=4.8, padding=(1.2, 2.2),
                   headings_style=FontFace(emphasis="B", color=(255, 255, 255), fill_color=NAVY),
                   cell_fill_color=(244, 246, 251), cell_fill_mode="ROWS", borders_layout="HORIZONTAL_LINES",
                   first_row_as_headings=True) as t:
        for r in [head] + rows:
            row = t.row()
            for c in r:
                row.cell(c)
    pdf.ln(3)


def render_image(pdf: FPDF, src: str, caption: str):
    """Imagem a toda a largura útil (ou menos, se for estreita), com legenda por baixo; muda de página se não couber."""
    from PIL import Image
    path = HERE / src
    with Image.open(path) as im:
        w_px, h_px = im.size
    w = min(150, w_px * 0.12)  # ecrã inteiro (1280 px) → 150 mm; imagens pequenas ficam mais pequenas
    h = w * h_px / w_px
    if pdf.get_y() + h + 9 > pdf.page_break_trigger:
        pdf.add_page()
    x = pdf.l_margin + (pdf.epw - w) / 2
    y = pdf.get_y() + 1.5
    pdf.image(str(path), x=x, y=y, w=w)
    pdf.set_draw_color(214, 219, 233)
    pdf.rect(x, y, w, h)
    pdf.set_xy(pdf.l_margin, y + h + 1)
    if caption:
        pdf.set_font("DejaVu", "I", 8.5)
        pdf.set_text_color(*MUTED)
        pdf.multi_cell(0, 4.2, caption, align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(2)


def clean(text: str) -> str:
    for k, v in EMOJI.items():
        text = text.replace(k, v)
    text = re.sub(r"\{(width|page)=[^}]*\}", "", text)
    return text.replace("  ", " ")


class Manual(FPDF):
    version = "1.0"

    def header(self):
        if self.page_no() == 1:
            return
        self.set_fill_color(*NAVY)
        self.rect(0, 0, self.w, 4, "F")
        self.set_fill_color(*CYAN)
        self.rect(0, 4, self.w * 0.55, 1.2, "F")
        self.set_fill_color(*YELLOW)
        self.rect(self.w * 0.55, 4, self.w * 0.25, 1.2, "F")
        self.set_fill_color(*ORANGE)
        self.rect(self.w * 0.80, 4, self.w * 0.20, 1.2, "F")
        self.image(str(LOGO), x=self.l_margin, y=9, h=11)
        self.set_xy(self.l_margin, 12)
        self.set_font("DejaVu", "", 8)
        self.set_text_color(*MUTED)
        self.cell(0, 5, f"Manual do Utilizador · versão {self.version}", align="R")
        self.set_y(26)

    def footer(self):
        if self.page_no() == 1:
            return
        self.set_y(-14)
        self.set_draw_color(227, 230, 240)
        self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
        self.set_font("DejaVu", "", 8)
        self.set_text_color(*MUTED)
        self.cell(0, 8, "Luena Design · A qualidade próxima de si", align="L")
        self.set_x(self.l_margin)
        self.cell(0, 8, f"Página {self.page_no()} de {{nb}}", align="R")


def build(out: Path):
    md = SRC.read_text(encoding="utf-8")
    # Versão e data a partir do cabeçalho do .md
    m = re.search(r"Versão\s+([\d.]+)\s+·\s+(.+)", md)
    version, vdate = (m.group(1), m.group(2).strip()) if m else ("1.0", date.today().strftime("%d/%m/%Y"))

    # Capa: tudo antes do primeiro "# 1." é a capa (logo, título, versão, introdução).
    cover_md, body_md = md.split("\n# 1.", 1)
    body_md = "# 1." + body_md
    intro = [l for l in cover_md.splitlines() if l.strip() and not l.startswith("![") and not l.startswith("# ")]

    pdf = Manual(format="A4")
    pdf.version = version
    pdf.set_margins(20, 20, 20)
    pdf.set_auto_page_break(True, margin=20)
    pdf.add_font("DejaVu", "", str(FONT_DIR / "DejaVuSans.ttf"))
    pdf.add_font("DejaVu", "B", str(FONT_DIR / "DejaVuSans-Bold.ttf"))
    pdf.add_font("DejaVu", "I", str(FONT_DIR / "DejaVuSans.ttf"))
    pdf.add_font("DejaVu", "BI", str(FONT_DIR / "DejaVuSans-Bold.ttf"))
    pdf.set_title("Manual do Utilizador · Luena Design")
    pdf.set_author("Luena Design")

    # ---------- Capa ----------
    pdf.add_page()
    pdf.set_fill_color(*NAVY_DEEP)
    pdf.rect(0, 0, pdf.w, 18, "F")
    for x0, w, c in [(0, 0.55, CYAN), (0.55, 0.25, YELLOW), (0.80, 0.20, ORANGE)]:
        pdf.set_fill_color(*c)
        pdf.rect(pdf.w * x0, 18, pdf.w * w, 2.5, "F")
    pdf.image(logo_for_pdf(), x=(pdf.w - 90) / 2, y=40, w=90)
    pdf.set_y(124)
    pdf.set_font("DejaVu", "B", 9)
    pdf.set_text_color(*NAVY)
    pdf.cell(0, 6, "A QUALIDADE PRÓXIMA DE SI", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.set_y(136)
    pdf.set_font("DejaVu", "B", 26)
    pdf.set_text_color(*NAVY_DEEP)
    pdf.cell(0, 14, "Manual do Utilizador", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.set_font("DejaVu", "", 12)
    pdf.set_text_color(*MUTED)
    pdf.multi_cell(0, 7, "Plataforma Luena Design: agente comercial, portal da equipa e Telegram", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(4)
    pdf.set_font("DejaVu", "B", 10)
    pdf.set_text_color(*NAVY)
    pdf.cell(0, 7, f"Versão {version} · {vdate}", align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(10)
    pdf.set_text_color(*INK)
    pdf.set_font("DejaVu", "", 10.5)
    for line in intro:
        if line.startswith("**Plataforma") or line.startswith("Versão"):
            continue
        if line.startswith(">"):
            txt = clean(line.lstrip("> ").replace("**", ""))
            pdf.set_fill_color(238, 244, 251)
            pdf.set_font("DejaVu", "B", 10)
            pdf.set_text_color(*NAVY_DEEP)
            pdf.multi_cell(0, 6.5, txt, fill=True, align="C", padding=(1.5, 4), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.set_font("DejaVu", "", 10.5)
            pdf.set_text_color(*INK)
        else:
            pdf.multi_cell(0, 6, clean(line.replace("**", "")), align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.ln(2)

    # ---------- Corpo ----------
    html = markdown.markdown(clean(body_md), extensions=["tables", "sane_lists"])
    html = re.sub(r"<blockquote>\s*<p>(.*?)</p>\s*</blockquote>", r"<p><b>\1</b></p>", html, flags=re.S)
    # O fpdf2 não aceita etiquetas dentro das células das tabelas: fica só o texto.
    html = re.sub(r"<(td|th)(\s[^>]*)?>(.*?)</\1>", lambda m: f"<{m.group(1)}{m.group(2) or ''}>{re.sub(r'<[^>]+>', '', m.group(3))}</{m.group(1)}>", html, flags=re.S)
    # Entrelinha um pouco acima de 1 (o 1.0 do fpdf2 cola as linhas); o espaço entre parágrafos é pequeno.
    html = re.sub(r"<(p|ul|ol)>(?!<img)", r'<\1 line-height="1.18">', html)
    sections = re.split(r"(?=<h1>)", html)
    # Texto compacto: menos espaço antes dos títulos, entre parágrafos e entre itens das listas.
    styles = {
        "h1": TextStyle(color=NAVY_DEEP, font_size_pt=17, font_style="B", t_margin=0.1, b_margin=0.3),
        "h2": TextStyle(color=NAVY, font_size_pt=12.5, font_style="B", t_margin=3.5, b_margin=0.25),
        "h3": TextStyle(color=NAVY, font_size_pt=11, font_style="B", t_margin=2.5, b_margin=0.2),
        "p": TextStyle(font_size_pt=BODY, t_margin=1.7),
        "li": TextStyle(font_size_pt=BODY, l_margin=5, t_margin=0.5),
        "ul": TextStyle(t_margin=1.2),
        "ol": TextStyle(t_margin=1.2),
        "a": FontFace(color=NAVY),
    }
    for sec in sections:
        if not sec.strip():
            continue
        pdf.add_page()
        for part in re.split(r"(<table>.*?</table>|<p><img [^>]*/?></p>)", sec, flags=re.S):
            if not part.strip():
                continue
            if part.startswith("<table>"):
                render_table(pdf, part)
                continue
            if part.startswith("<p><img"):
                src = re.search(r'src="([^"]+)"', part).group(1)
                alt = re.search(r'alt="([^"]*)"', part)
                render_image(pdf, src, alt.group(1) if alt else "")
                continue
            pdf.set_font("DejaVu", "", BODY)
            pdf.set_text_color(*INK)
            pdf.write_html(part, tag_styles=styles, li_prefix_color=CYAN, ul_bullet_char="•")
    pdf.output(str(out))
    return out


if __name__ == "__main__":
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "manual-luena.pdf"
    print(build(out))
