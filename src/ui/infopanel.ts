// 오른쪽 정보 패널: 파일 정보와 사진 EXIF

import { api, imageSrc, thumbUrl, type Entry } from "../api";
import { t } from "../i18n";
import { fileBadge, icon } from "../icons";
import { debounce, formatDate, formatSize, h } from "../util";

const MAIN_EXIF = ["Make", "Model", "LensModel", "DateTimeOriginal", "ExposureTime", "FNumber", "PhotographicSensitivity", "FocalLength", "FocalLengthIn35mmFilm", "ExposureBiasValue", "Flash", "WhiteBalance", "Software"];

export class InfoPanel {
  private seq = 0;
  private current: string | null = null;

  constructor(private el: HTMLElement) {}

  get visible() { return !this.el.hidden; }

  setVisible(v: boolean) {
    this.el.hidden = !v;
    if (v && this.pending !== undefined) this.render(this.pending);
  }

  private pending: Entry | null | undefined;

  show = debounce((e: Entry | null) => {
    this.pending = e;
    if (!this.visible) return;
    this.render(e);
  }, 120);

  private row(label: string, value: string, copy = false) {
    const v = h("div", { class: "ip-val", text: value, title: value });
    if (copy) {
      v.classList.add("copyable");
      v.onclick = () => navigator.clipboard.writeText(value);
    }
    return h("div", { class: "ip-row" }, h("div", { class: "ip-key", text: label }), v);
  }

  private async render(e: Entry | null) {
    const seq = ++this.seq;
    if (!e) {
      this.current = null;
      this.el.replaceChildren(h("div", { class: "ip-empty", text: t.noSelection }));
      return;
    }
    if (this.current === e.path + e.mtime) return;
    this.current = e.path + e.mtime;

    const preview = h("div", { class: "ip-preview", html: fileBadge(e.kind, e.ext) });
    if (e.kind === "image" || e.kind === "video" || e.kind === "pdf" || e.kind === "audio") {
      const img = new Image();
      img.onload = () => preview.replaceChildren(img);
      img.src = e.kind === "image" && e.ext === "svg" ? imageSrc(e) : thumbUrl(e.path, 512, e.mtime);
    }
    const basic = h("div", { class: "ip-section" },
      h("div", { class: "ip-title", text: e.name }),
      this.row(t.kind, `${t.kinds[e.kind] ?? e.kind}${e.ext ? ` (.${e.ext})` : ""}`),
      e.is_dir ? null : this.row(t.size, `${formatSize(e.size)} (${e.size.toLocaleString()} B)`),
      this.row(t.modified, formatDate(e.mtime)),
    );
    const extra = h("div", { class: "ip-section" });
    const locRow = this.row(t.location, e.path, true);
    this.el.replaceChildren(preview, basic, extra, h("div", { class: "ip-section" }, locRow));

    try {
      const info = await api.fileInfo(e.path);
      if (seq !== this.seq) return;
      if (info.width && info.height) {
        basic.append(this.row(t.dimensions, `${info.width.toLocaleString()} × ${info.height.toLocaleString()} (${((info.width * info.height) / 1e6).toFixed(1)}MP)`));
      }
      if (info.ctime) basic.append(this.row(t.created, formatDate(info.ctime)));
      if (e.kind !== "image") return;
      const ex = await api.readExif(e.path);
      if (seq !== this.seq || !ex.fields.length) return;
      const map = new Map(ex.fields.map((f) => [f.tag, f.value]));
      extra.append(h("div", { class: "ip-subtitle", html: `${icon("image", 14)}<span>${t.camera}</span>` }));
      for (const k of MAIN_EXIF) {
        const v = map.get(k);
        if (v) extra.append(this.row(t.exifLabels[k] ?? k, v));
      }
      if (ex.gps) {
        const [la, lo] = ex.gps;
        const link = h("a", { class: "ip-link", href: "#", html: `${icon("map", 14)}<span>${la.toFixed(5)}, ${lo.toFixed(5)}</span>` });
        link.onclick = (ev) => { ev.preventDefault(); api.openExternal(`https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=16/${la}/${lo}`); };
        extra.append(h("div", { class: "ip-row" }, h("div", { class: "ip-key", text: t.gps }), link));
      }
      const all = h("details", { class: "ip-all" }, h("summary", { text: `${t.allExif} (${ex.fields.length})` }));
      for (const f of ex.fields) all.append(this.row(f.tag, f.value));
      extra.append(all);
    } catch {
      /* 정보가 없어도 패널은 유지 */
    }
  }
}
