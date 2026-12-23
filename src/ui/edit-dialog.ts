// 사진 편집 모드: 뷰어 안에서 큰 미리보기 + 오른쪽 도구 패널.
// 회전 · 뒤집기 · 크기 · 형식 변환 → 저장(원본은 휴지통) / 새 이름으로 저장 / 취소

import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, imageSrc, type Entry } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { dirname, h } from "../util";
import { toast } from "./overlay";

export const SAVE_FORMATS: [string, string][] = [["keep", ""], ["jpg", "JPG"], ["png", "PNG"], ["webp", "WebP"], ["bmp", "BMP"]];
const JPEG = ["jpg", "jpeg", "jfif", "jpe"];

export interface ImageEditor { close(): void; key(e: KeyboardEvent): boolean }

export function openImageEditor(host: HTMLElement, entry: Entry, onSaved: (path: string) => void, onClose: () => void): ImageEditor {
  let rotate = 0, flipH = false, flipV = false, keepRatio = true, format = "keep", quality = 92;
  let natW = 0, natH = 0;

  const img = h("img", { class: "ie-img", src: imageSrc(entry), alt: "" }) as HTMLImageElement;
  const wIn = h("input", { class: "ed-num", type: "number", min: "1", max: "30000", title: t.width }) as HTMLInputElement;
  const hIn = h("input", { class: "ed-num", type: "number", min: "1", max: "30000", title: t.height }) as HTMLInputElement;
  const ratio = h("input", { type: "checkbox", class: "check" }) as HTMLInputElement;
  ratio.checked = true;
  const qual = h("input", { type: "range", min: "40", max: "100", step: "1", value: String(quality), class: "ed-quality" }) as HTMLInputElement;
  const qualLabel = h("span", { class: "ed-qv" });
  const qualRow = h("div", { class: "ie-sec" }, h("div", { class: "ie-label", text: t.quality }), h("div", { class: "ed-row" }, qual, qualLabel));
  const sizeInfo = h("div", { class: "ie-sub" });

  const rotated = () => rotate % 180 !== 0;
  const baseSize = () => (rotated() ? [natH, natW] : [natW, natH]);
  const paint = () => {
    img.style.transform = `rotate(${rotate}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`;
    // 90도 돌리면 가로세로가 바뀌므로 화면 안에 들어오게 줄인다
    img.classList.toggle("rot", rotated());
    const outFmt = format === "keep" ? entry.ext : format;
    qualRow.hidden = !JPEG.includes(outFmt);
    qual.style.setProperty("--p", String((quality - 40) / 60));
    qualLabel.textContent = String(quality);
    const [bw, bh] = baseSize();
    sizeInfo.textContent = bw ? `${t.original}: ${bw} × ${bh}` : "";
  };
  const resetSize = () => { const [w, hh] = baseSize(); wIn.value = String(w); hIn.value = String(hh); paint(); };
  img.onload = () => { natW = img.naturalWidth; natH = img.naturalHeight; resetSize(); };

  const tool = (ic: string, label: string, fn: () => void) =>
    h("button", { class: "ie-tool", title: label, html: `${icon(ic, 20)}<span>${label}</span>`, onclick: () => { fn(); paint(); } });

  wIn.oninput = () => {
    const [bw, bh] = baseSize();
    if (keepRatio && bw) hIn.value = String(Math.max(1, Math.round((Number(wIn.value) * bh) / bw)));
  };
  hIn.oninput = () => {
    const [bw, bh] = baseSize();
    if (keepRatio && bh) wIn.value = String(Math.max(1, Math.round((Number(hIn.value) * bw) / bh)));
  };
  ratio.onchange = () => { keepRatio = ratio.checked; };
  qual.oninput = () => { quality = Number(qual.value); paint(); };
  const pct = (p: number) => h("button", {
    class: "chip-btn", text: `${p}%`,
    onclick: () => { const [bw, bh] = baseSize(); wIn.value = String(Math.round((bw * p) / 100)); hIn.value = String(Math.round((bh * p) / 100)); },
  });

  const seg = h("div", { class: "seg wrap" });
  for (const [v, label] of SAVE_FORMATS) {
    const b = h("button", { class: `seg-btn${v === format ? " on" : ""}`, text: v === "keep" ? `${t.keepFormat} (${entry.ext.toUpperCase()})` : label });
    b.onclick = () => { format = v; seg.querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("on", x === b)); paint(); };
    seg.append(b);
  }

  const opts = () => ({
    rotate, flip_h: flipH, flip_v: flipV,
    width: Number(wIn.value) || null, height: Number(hIn.value) || null,
    max_edge: null, scale: null, unique: false,
    format, quality,
  });
  const busy = (b: boolean) => { saveBtn.disabled = saveAsBtn.disabled = cancelBtn.disabled = b; };
  const run = async (dest: string) => {
    busy(true);
    try {
      const out = await api.imageSave(entry.path, dest, opts());
      toast(t.saved);
      close();
      onSaved(out);
    } catch (e) {
      toast(`${t.saveFailed}: ${e}`, "error");
      busy(false);
    }
  };
  const saveAs = async () => {
    const ext = format === "keep" ? entry.ext : format;
    const base = entry.name.replace(/\.[^.]+$/, "");
    const p = await saveDialog({
      defaultPath: `${dirname(entry.path)}\\${base}_${t.editedSuffix}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    }).catch(() => null);
    if (p) run(p);
  };
  const saveBtn = h("button", { class: "btn primary", html: `${icon("save", 16)}<span>${t.save}</span>`, title: `${t.save} (Ctrl+S)`, onclick: () => run(entry.path) }) as HTMLButtonElement;
  const saveAsBtn = h("button", { class: "btn", text: t.saveAs, onclick: saveAs }) as HTMLButtonElement;
  const cancelBtn = h("button", { class: "btn subtle", text: t.cancel, title: `${t.cancel} (Esc)`, onclick: () => close() }) as HTMLButtonElement;

  const panel = h("aside", { class: "ie-panel" },
    h("div", { class: "ie-title", html: `${icon("edit", 20)}<span>${t.editMode}</span>` }),
    h("div", { class: "ie-sec" },
      h("div", { class: "ie-label", text: t.rotateFlip }),
      h("div", { class: "ie-tools" },
        tool("rotateLeft", t.rotateLeft, () => { rotate = (rotate + 270) % 360; resetSize(); }),
        tool("rotateRight", t.rotateRight, () => { rotate = (rotate + 90) % 360; resetSize(); }),
        tool("flipH", t.flipH, () => { flipH = !flipH; }),
        tool("flipV", t.flipV, () => { flipV = !flipV; }),
      ),
    ),
    h("div", { class: "ie-sec" },
      h("div", { class: "ie-label", text: t.resize }),
      h("div", { class: "ed-row" }, wIn, h("span", { class: "ed-x", text: "×" }), hIn, h("span", { class: "ed-unit", text: "px" })),
      h("div", { class: "ed-row" }, h("label", { class: "ed-ratio" }, ratio, h("span", { text: t.keepRatio })), h("span", { class: "fill" }), pct(25), pct(50), pct(75)),
      sizeInfo,
    ),
    h("div", { class: "ie-sec" }, h("div", { class: "ie-label", text: t.saveFormat }), seg),
    qualRow,
    h("div", { class: "fill" }),
    h("div", { class: "ie-hint", text: t.overwriteSub }),
    h("div", { class: "ie-actions" }, cancelBtn, saveAsBtn, saveBtn),
  );
  const root = h("div", { class: "img-editor" }, h("div", { class: "ie-preview" }, img), panel);
  host.append(root);
  paint();

  function close() {
    root.remove();
    onClose();
  }
  return {
    close,
    key(e) {
      if (e.key === "Escape") { close(); return true; }
      if (e.ctrlKey && (e.key === "s" || e.key === "S")) { e.shiftKey ? saveAs() : run(entry.path); return true; }
      if (e.key === "r" || e.key === "R") { (e.shiftKey ? panel.querySelectorAll<HTMLButtonElement>(".ie-tool")[0] : panel.querySelectorAll<HTMLButtonElement>(".ie-tool")[1]).click(); return true; }
      return false;
    },
  };
}
