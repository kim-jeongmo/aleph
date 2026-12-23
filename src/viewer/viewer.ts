// 뷰어 본체: 형식별 뷰어 선택, 이전/다음, 필름스트립, 슬라이드쇼, 조작 바

import { api, fileUrl, thumbUrl, type Entry } from "../api";
import { t } from "../i18n";
import { fileBadge, icon } from "../icons";
import { settings } from "../settings";
import { clamp, h } from "../util";
import { confirmDialog, toast } from "../ui/overlay";
import { openImageEditor, type ImageEditor } from "../ui/edit-dialog";
import { ImageViewer, preloadImage } from "./image";
import { ModelViewer } from "./model";
import { CSV_EXT, CsvViewer } from "./csv";
import { AudioViewer, MpvVideoViewer, VideoViewer, mpvAvailable } from "./media";
import { CodeViewer, FontViewer, HtmlViewer, InfoViewer, MarkdownViewer, OFFICE_EXT, OfficeViewer, PdfViewer } from "./docs";
import type { SubViewer, ViewerContext } from "./types";

export interface ViewerEvents {
  close(): void;
  changed(): void;
  indexChanged(entry: Entry, index: number): void;
  openPath(path: string): void;
  toggleInfo(): void;
  toggleFullscreen(): void;
  context(entry: Entry, x: number, y: number): void;
  /** 편집해서 저장했다 */
  saved(path: string): void;
}

const FILM_THUMB_KINDS = new Set(["image", "video", "audio", "pdf", "office", "font"]);

let useMpv = false;
mpvAvailable().then((ok) => { useMpv = ok; });

function create(ctx: ViewerContext): SubViewer {
  switch (ctx.entry.kind) {
    case "image": return new ImageViewer(ctx);
    // libmpv가 있으면 모든 형식을 mpv로, 없거나 압축 안 파일이면 웹 플레이어로
    case "video": return useMpv && !ctx.entry.path.includes("|") ? new MpvVideoViewer(ctx) : new VideoViewer(ctx);
    case "audio": return new AudioViewer(ctx);
    case "pdf": return new PdfViewer(ctx);
    case "html": return new HtmlViewer(ctx);
    case "markdown": return new MarkdownViewer(ctx);
    case "text": case "code": return CSV_EXT.has(ctx.entry.ext) ? new CsvViewer(ctx) : new CodeViewer(ctx);
    case "font": return new FontViewer(ctx);
    case "model": return new ModelViewer(ctx);
    case "office": return OFFICE_EXT.has(ctx.entry.ext) ? new OfficeViewer(ctx) : new InfoViewer(ctx);
    default: return new InfoViewer(ctx);
  }
}

export class Viewer {
  readonly el: HTMLElement;
  private sniffSeq = 0;
  private stage: HTMLElement;
  private bar: HTMLElement;
  private film: HTMLElement;
  private counter: HTMLElement;
  private zoomLabel: HTMLElement;
  private zoomGroup: HTMLElement;
  private slideBtn: HTMLElement;
  private editBtn: HTMLElement;
  private editor: ImageEditor | null = null;
  private files: Entry[] = [];
  index = -1;
  sub: SubViewer | null = null;
  private slideTimer: number | undefined;
  private hideTimer: number | undefined;

  constructor(root: HTMLElement, private ev: ViewerEvents) {
    this.el = root;
    this.stage = h("div", { class: "stage" });
    const btn = (ic: string, title: string, fn: () => void, cls = "") =>
      h("button", { class: `vbtn ${cls}`, title, html: icon(ic, 18), onclick: fn });

    this.counter = h("span", { class: "counter" });
    this.zoomLabel = h("button", { class: "zoom-label", title: t.actual, onclick: () => this.sub?.zoom?.actual() });
    this.zoomGroup = h("div", { class: "vgroup zoom-group" },
      btn("zoomOut", `${t.zoomOut} (-)`, () => this.sub?.zoom?.zoomBy(0.8)),
      this.zoomLabel,
      btn("zoomIn", `${t.zoomIn} (+)`, () => this.sub?.zoom?.zoomBy(1.25)),
      btn("fit", `${t.fit} (0)`, () => this.sub?.zoom?.fit()),
      btn("rotateLeft", `${t.rotateLeft} (Shift+R)`, () => this.sub?.zoom?.rotate(-90)),
      btn("rotateRight", `${t.rotateRight} (R)`, () => this.sub?.zoom?.rotate(90)),
    );
    this.slideBtn = btn("play", `${t.slideshow} (S)`, () => this.toggleSlideshow());
    this.editBtn = btn("edit", `${t.edit} (E)`, () => this.edit());
    this.bar = h("div", { class: "vbar" },
      h("div", { class: "vgroup" },
        btn("grid", `${t.backToList} (Enter)`, () => this.ev.close()),
      ),
      h("div", { class: "vgroup" },
        btn("left", `${t.prev} (←)`, () => this.prev()),
        this.counter,
        btn("right", `${t.next} (→)`, () => this.next()),
      ),
      this.zoomGroup,
      h("div", { class: "vgroup" },
        this.editBtn,
        this.slideBtn,
        btn("info", `${t.info} (I)`, () => this.ev.toggleInfo()),
        btn("fullscreen", `${t.fullscreen} (F)`, () => this.ev.toggleFullscreen()),
      ),
    );
    this.film = h("div", { class: "filmstrip" });
    this.film.addEventListener("click", (e) => {
      const it = (e.target as HTMLElement).closest(".film-item") as HTMLElement | null;
      if (it) this.show(Number(it.dataset.idx));
    });
    this.film.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.film.scrollLeft += e.deltaY + e.deltaX;
    }, { passive: false });

    this.stage.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const cur = this.files[this.index];
      if (cur) this.ev.context(cur, e.clientX, e.clientY);
    });
    // 전체 화면에서 마우스를 움직이면 조작 바 표시
    this.el.addEventListener("mousemove", () => this.poke());
    this.el.addEventListener("mousedown", () => this.poke());
    this.el.addEventListener("mouseleave", () => { clearTimeout(this.hideTimer); this.el.classList.remove("poked"); });

    root.append(this.stage, this.bar, this.film);
  }

  get current(): Entry | null { return this.files[this.index] ?? null; }
  get list() { return this.files; }

  /** 이동 대상 목록 갱신 (폴더 내용이 바뀌었을 때) */
  setFiles(files: Entry[]) {
    const cur = this.current;
    this.files = files;
    if (cur) {
      const i = files.findIndex((f) => f.path === cur.path);
      this.index = i;
    }
    this.renderFilm();
  }

  open(files: Entry[], index: number) {
    this.files = files;
    this.index = -1;
    this.show(index);
  }

  async show(i: number) {
    if (!this.files.length) return;
    if (i !== this.index && !(await this.canLeave())) return;
    this.editor?.close();
    i = clamp(i, 0, this.files.length - 1);
    const e = this.files[i];
    if (i === this.index && this.sub) return;
    // 모르는 확장자(go.mod 등)는 내용 앞부분을 보고 글 파일이면 글로 보여준다
    if (e.kind === "unknown" && !e.path.includes("|")) {
      const req = ++this.sniffSeq;
      const info = await api.fileInfo(e.path).catch(() => null);
      if (req !== this.sniffSeq) return; // 그사이 다른 파일로 넘어감
      if (info && info.kind !== "unknown") e.kind = info.kind;
    } else {
      this.sniffSeq++;
    }
    this.sub?.destroy();
    this.sub = null;
    this.index = i;
    this.stage.replaceChildren();
    this.stage.dataset.kind = e.kind;
    const ctx: ViewerContext = {
      entry: e,
      stage: this.stage,
      changed: () => this.updateBar(),
      openPath: (p) => this.ev.openPath(p),
      next: () => this.next(),
      prev: () => this.prev(),
    };
    try {
      this.sub = create(ctx);
    } catch (err) {
      console.error(err);
      this.sub = new InfoViewer(ctx);
    }
    this.updateBar();
    this.renderFilm();
    this.preloadNeighbors();
    this.ev.indexChanged(e, i);
    if (this.slideTimer) this.armSlideshow();
  }

  next() {
    if (this.index < this.files.length - 1) this.show(this.index + 1);
    else if (this.slideTimer) this.show(0);
    else toast(`${this.files.length} / ${this.files.length}`);
  }
  prev() {
    if (this.index > 0) this.show(this.index - 1);
    else toast(`1 / ${this.files.length}`);
  }

  private preloadNeighbors() {
    for (const d of [1, -1, 2]) {
      const n = this.files[this.index + d];
      if (n?.kind === "image") preloadImage(n);
    }
  }

  updateBar() {
    this.counter.textContent = `${(this.index + 1).toLocaleString()} / ${this.files.length.toLocaleString()}`;
    const z = this.sub?.zoom;
    this.zoomGroup.hidden = !z;
    if (z) this.zoomLabel.textContent = `${Math.round(z.scale * 100)}%`;
    const cur = this.current;
    // 편집 단추: 사진이나 고칠 수 있는 글 파일일 때만
    this.editBtn.hidden = !cur || cur.path.includes("|") || !(cur.kind === "image" || this.sub?.edit) || !!this.sub?.editing;
    this.ev.changed();
  }

  private renderFilm() {
    const n = this.files.length;
    const from = Math.max(0, this.index - 40), to = Math.min(n, this.index + 41);
    const frag = document.createDocumentFragment();
    const dpr = devicePixelRatio || 1;
    const size = Math.ceil((64 * dpr) / 64) * 64;
    for (let i = from; i < to; i++) {
      const f = this.files[i];
      const item = h("div", { class: `film-item${i === this.index ? " cur" : ""}`, "data-idx": String(i), title: f.name });
      item.innerHTML = fileBadge(f.kind, f.ext);
      if (FILM_THUMB_KINDS.has(f.kind)) {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => { item.replaceChildren(img); };
        img.src = f.ext === "svg" ? fileUrl(f.path) : thumbUrl(f.path, size, f.mtime);
      }
      frag.append(item);
    }
    this.film.replaceChildren(frag);
    const cur = this.film.querySelector(".cur") as HTMLElement | null;
    if (cur) this.film.scrollLeft = cur.offsetLeft - this.film.clientWidth / 2 + cur.clientWidth / 2;
  }

  toggleSlideshow() {
    if (this.slideTimer) {
      clearInterval(this.slideTimer);
      this.slideTimer = undefined;
      this.slideBtn.innerHTML = icon("play", 18);
      toast(t.slideshowOff);
    } else {
      this.armSlideshow();
      this.slideBtn.innerHTML = icon("pause", 18);
      toast(t.slideshowOn);
    }
  }

  private armSlideshow() {
    clearInterval(this.slideTimer);
    this.slideTimer = window.setInterval(() => this.next(), settings.slideshowSec * 1000);
  }

  stopSlideshow() { if (this.slideTimer) this.toggleSlideshow(); }

  private poke() {
    this.el.classList.add("poked");
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      // 막대 위에 마우스가 있거나 메뉴가 열려 있으면 숨기지 않는다
      if (this.bar.matches(":hover") || document.querySelector(".ctx-menu")) this.poke();
      else this.el.classList.remove("poked");
    }, 2200);
  }

  get editing() { return !!this.editor || !!this.sub?.editing; }
  /** 하위 뷰어가 키를 먼저 받아야 하는 상태 (예: CSV 표에서 칸을 고름) */
  get capturing() { return !!this.sub?.capturing; }

  /** 편집 모드 시작. 사진은 편집 화면, 글 파일은 바로 고치기 */
  edit(): boolean {
    const cur = this.current;
    if (!cur || this.editing) return false;
    if (cur.kind === "image") {
      if (cur.path.includes("|")) { toast(t.cantEditArchive, "error"); return true; }
      this.stopSlideshow();
      this.el.classList.add("editing");
      this.editor = openImageEditor(this.el, cur, (p) => this.ev.saved(p), () => {
        this.editor = null;
        this.el.classList.remove("editing");
      });
      return true;
    }
    if (this.sub?.edit) { this.sub.edit(); this.updateBar(); return true; }
    return false;
  }

  /** 저장 안 한 글이 있으면 물어보고, 떠나도 되면 true */
  async canLeave(): Promise<boolean> {
    if (!this.sub?.dirty) return true;
    return confirmDialog(t.discardTitle, t.discardSub, t.discard, true);
  }

  key(e: KeyboardEvent): boolean {
    if (this.editor) return this.editor.key(e);
    if (this.sub?.key?.(e)) return true;
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    switch (e.key) {
      case "ArrowRight": case "PageDown": case " ": this.next(); return true;
      case "ArrowLeft": case "PageUp": case "Backspace": this.prev(); return true;
      case "Home": this.show(0); return true;
      case "End": this.show(this.files.length - 1); return true;
      case "s": case "S": this.toggleSlideshow(); return true;
      case "e": case "E": return this.edit();
    }
    return false;
  }

  status(): string { return this.sub?.status?.() ?? ""; }

  close() {
    this.editor?.close();
    this.stopSlideshow();
    this.sub?.destroy();
    this.sub = null;
    this.index = -1;
    this.stage.replaceChildren();
    this.film.replaceChildren();
  }
}
