import test from "node:test";
import assert from "node:assert/strict";
import { cleanTexts, defaultLayout, fileKeys, flatPrompt, parseSettings, preflightLines, suggestTexts } from "./creative2d.ts";

test("suggestTexts apanha aspas e sequências em maiúsculas, sem repetir", () => {
  const s = suggestTexts("Regata camuflada com «Bairro Militar» no topo, RUNNERS ao centro e DUAS SEM TIRAR na lateral. \"Bairro Militar\" outra vez");
  assert.deepEqual(s, ["Bairro Militar", "DUAS SEM TIRAR"]);
  assert.deepEqual(suggestTexts("ESCOLA SÃO JOSÉ 2026 e logo"), ["ESCOLA SÃO JOSÉ 2026"]);
});
test("defaultLayout: arco no topo, recto ao centro, arco por baixo", () => {
  const l = defaultLayout(["A B", "C", "D", "E"]);
  assert.deepEqual(l.map((t) => t.mode), ["arco", "reto", "arco_baixo", "reto"]);
  assert.equal(defaultLayout(["SÓ UM"])[0].mode, "reto");
});
test("cleanTexts limita valores, cor e modo; texto fica exactamente como escrito", () => {
  const t = cleanTexts([{ text: "SÃO SILVESTRE", mode: "x", y: 9, color: "red", font: "comic" }, { text: "   " }]);
  assert.equal(t.length, 1);
  assert.equal(t[0].text, "SÃO SILVESTRE");
  assert.equal(t[0].mode, "reto"); assert.equal(t[0].y, 1); assert.equal(t[0].color, "#111111"); assert.equal(t[0].font, "blackops");
});
test("fileKeys por modo de cor", () => {
  assert.deepEqual(fileKeys("rgb"), ["preview", "svg", "png_rgb", "pdf_rgb", "eps_rgb"]);
  assert.deepEqual(fileKeys("cmyk"), ["preview", "svg", "tif_cmyk", "pdf_cmyk", "eps_cmyk"]);
  assert.equal(fileKeys("ambos").length, 8);
});
test("parseSettings ignora tamanhos inválidos e tem omissão", () => {
  assert.equal(parseSettings({ sizes: [{ key: "x", w: 0, h: 10 }] }).sizes[0].key, "regata_frente");
  assert.equal(parseSettings({ sizes: [{ key: "b", label: "B", w: 150, h: 90 }], default_colors: 6 }).default_colors, 6);
});
test("flatPrompt pede arte plana sem texto, na proporção do produto", () => {
  const p = flatPrompt("Regata", "camuflado verde", 60, 80, 6, 1);
  assert.match(p, /SEM QUALQUER TEXTO/); assert.match(p, /60:80, vertical/); assert.match(p, /no máximo 6 cores/); assert.match(p, /sem manequim/);
});
test("preflightLines resume a pré-verificação", () => {
  const l = preflightLines({ ok: true, dpi: 300, px: [7087, 9449], cm: [60, 80], dpi_ok: true, colors: 7, svg_mb: 0.1, text_ok: true, warnings: ["x"], raster_in_svg: false, icc: "default_cmyk.icc" });
  assert.equal(l.length, 5); assert.match(l[0], /300 DPI a 60×80 cm/); assert.match(l[4], /⚠️ x/);
});
