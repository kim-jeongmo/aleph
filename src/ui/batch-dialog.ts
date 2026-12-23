// 사진 여러 장 한꺼번에 편집: 회전 · 크기 · 형식 변환 → 저장 위치 선택 → 진행률

import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, type Entry } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { basename, dirname, h } from "../util";
import { SAVE_FORMATS } from "./edit-dialog";
import { modal, toast } from "./overlay";

function seg<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void): HTMLElement {
  const box = h("div", { class: "seg wrap" });
  for (const [v, label] of options) {
    const b = h("button", { class: `seg-btn${v === value ? " on" : ""}`, text: label });
    b.onclick = () => { box.querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("on", x === b)); onChange(v); };
    box.append(b);
  }
  return box;
}

export function openBatchDialog(files: Entry[], done: () => void) {
  let rotate = 0, resize: "none" | "long" | "pct" = "none", format = "keep", quality = 90;
  let out: "suffix" | "folder" | "overwrite" = "suffix";
  let folder = "";
  let running = false, stopFlag = false;

  const longIn = h("input", { class: "ed-num", type: "number", min: "16", max: "30000", value: "1920" }) as HTMLInputElement;
  const pctIn = h("input", { class: "ed-num", type: "number", min: "1", max: "1000", value: "50" }) as HTMLInputElement;
  const sizeExtra = h("div", { class: "ed-row" });
  const paintSize = () => {
    sizeExtra.replaceChildren(
      ...(resize === "long" ? [longIn, h("span", { class: "ed-unit", text: "px" })] : resize === "pct" ? [pctIn, h("span", { class: "ed-unit", text: "%" })] : []),
    );
  };
  const qual = h("input", { type: "range", min: "40", max: "100", value: String(quality), class: "ed-quality" }) as HTMLInputElement;
  const qv = h("span", { class: "ed-qv", text: String(quality) });
  const qualRow = h("div", { class: "ed-row" }, h("span", { class: "ed-label", text: t.quality }), qual, qv);
  qual.oninput = () => { quality = Number(qual.value); qv.textContent = qual.value; qual.style.setProperty("--p", String((quality - 40) / 60)); };
  qual.oninput(new Event("input"));
  const paintQual = () => { qualRow.hidden = format !== "jpg" && !(format === "keep" && files.some((f) => ["jpg", "jpeg"].includes(f.ext))); };

  const folderLabel = h("span", { class: "batch-folder", text: "" });
  const pickBtn = h("button", { class: "btn", html: `${icon("folderOpen", 16)}<span>${t.chooseFolder}</span>` });
  pickBtn.onclick = async () => {
    const p = await openDialog({ directory: true, defaultPath: dirname(files[0].path) }).catch(() => null);
    if (typeof p === "string") { folder = p; folderLabel.textContent = p; }
  };
  const folderRow = h("div", { class: "ed-row" }, pickBtn, folderLabel);
  const paintOut = () => { folderRow.hidden = out !== "folder"; };

  const bar = h("div", { class: "progress" }, h("div", { class: "progress-fill" }));
  const progText = h("div", { class: "progress-text" });
  const prog = h("div", { class: "batch-progress" }, bar, progText);
  prog.hidden = true;

  const startBtn = h("button", { class: "btn primary", html: `${icon("play", 16)}<span>${t.start}</span>` }) as HTMLButtonElement;
  const closeBtn = h("button", { class: "btn subtle", text: t.close }) as HTMLButtonElement;

  const destFor = (f: Entry): string => {
    const base = basename(f.path).replace(/\.[^.]+$/, "");
    const keepOk = ["jpg", "jpeg", "jpe", "jfif", "png", "webp", "bmp"].includes(f.ext);
    const ext = format === "keep" ? (keepOk ? f.ext : "png") : format;
    if (out === "overwrite") return f.path;
    if (out === "folder") return `${folder}\\${base}.${ext}`;
    return `${dirname(f.path)}\\${base}_${t.editedSuffix}.${ext}`;
  };

  startBtn.onclick = async () => {
    if (running) { stopFlag = true; return; }
    if (out === "folder" && !folder) { toast(t.chooseFolder, "error"); return; }
    running = true; stopFlag = false;
    startBtn.innerHTML = `${icon("pause", 16)}<span>${t.stop}</span>`;
    closeBtn.disabled = true;
    prog.hidden = false;
    let ok = 0, fail = 0;
    const errors: string[] = [];
    for (let i = 0; i < files.length && !stopFlag; i++) {
      const f = files[i];
      progText.textContent = `${i + 1} / ${files.length}  ·  ${f.name}`;
      (bar.firstElementChild as HTMLElement).style.width = `${(i / files.length) * 100}%`;
      try {
        await api.imageSave(f.path, destFor(f), {
          rotate, flip_h: false, flip_v: false, width: null, height: null,
          max_edge: resize === "long" ? Number(longIn.value) || null : null,
          scale: resize === "pct" ? Number(pctIn.value) || null : null,
          unique: out !== "overwrite",
          format, quality,
        });
        ok++;
      } catch (e) {
        fail++;
        if (errors.length < 5) errors.push(`${f.name}: ${e}`);
      }
    }
    (bar.firstElementChild as HTMLElement).style.width = "100%";
    progText.textContent = t.batchDone(ok, fail) + (errors.length ? `\n${errors.join("\n")}` : "");
    running = false;
    startBtn.innerHTML = `${icon("play", 16)}<span>${t.start}</span>`;
    closeBtn.disabled = false;
    toast(t.batchDone(ok, fail), fail ? "error" : "info");
    done();
  };

  const m = modal(h("div", { class: "batch" },
    h("div", { class: "modal-title", text: t.batchTitle(files.length) }),
    h("div", { class: "batch-names", text: files.slice(0, 6).map((f) => f.name).join(", ") + (files.length > 6 ? ` … +${files.length - 6}` : "") }),
    h("div", { class: "ed-row" }, h("span", { class: "ed-label", text: t.batchRotate }),
      seg<string>([["0", t.rotNone], ["270", `↺ ${t.rotateLeft}`], ["90", `↻ ${t.rotateRight}`], ["180", "180°"]], "0", (v) => { rotate = Number(v); })),
    h("div", { class: "ed-row" }, h("span", { class: "ed-label", text: t.batchResize }),
      seg<"none" | "long" | "pct">([["none", t.resizeNone], ["long", t.resizeLong], ["pct", t.resizePct]], "none", (v) => { resize = v; paintSize(); }), sizeExtra),
    h("div", { class: "ed-row" }, h("span", { class: "ed-label", text: t.saveFormat }),
      seg<string>(SAVE_FORMATS.map(([v, l]) => [v, v === "keep" ? t.keepFormat : l]), "keep", (v) => { format = v; paintQual(); })),
    qualRow,
    h("div", { class: "ed-row top" }, h("span", { class: "ed-label", text: t.output }),
      h("div", { class: "batch-out" },
        seg<"suffix" | "folder" | "overwrite">([["suffix", t.outSuffix], ["folder", t.outFolder], ["overwrite", t.outOverwrite]], "suffix", (v) => { out = v; paintOut(); }),
        folderRow,
      )),
    prog,
    h("div", { class: "modal-actions" }, closeBtn, startBtn),
  ), { wide: true, className: "batch-modal" });
  closeBtn.onclick = () => { if (!running) m.close(); };
  paintSize(); paintQual(); paintOut();
}
