// 가상 스크롤 파일 목록 — 화면에 보이는 칸만 DOM으로 만든다. 수만 개 파일도 가볍다.
// 보기 모드는 Windows 탐색기와 같다: 아주 큰/큰/보통 아이콘, 작은 아이콘, 타일, 자세히

import type { Entry } from "../api";
import { fileUrl, thumbUrl } from "../api";
import { t } from "../i18n";
import { fileBadge, smallIcon } from "../icons";
import { clamp, formatDate, formatSize } from "../util";

export type ViewMode = "xl" | "lg" | "md" | "sm" | "tiles" | "details";
export const ICON_MODES = new Set<ViewMode>(["xl", "lg", "md"]);

const THUMB_KINDS = new Set(["image", "video", "audio", "pdf", "office", "font", "html"]);
const PAD = 10;

export interface GridEvents {
  open(entry: Entry, index: number): void;
  select(entry: Entry | null, index: number): void;
  context(entry: Entry | null, index: number, x: number, y: number): void;
}

export function typeLabel(e: Entry): string {
  if (e.is_dir) return t.kinds.folder;
  const kind = t.kinds[e.kind] ?? t.kinds.unknown;
  const ext = e.ext.toUpperCase();
  return ext && !kind.startsWith(ext) ? `${ext} ${kind}` : kind;
}

export class Grid {
  readonly scroll: HTMLElement;
  private spacer: HTMLElement;
  private items: Entry[] = [];
  private cells = new Map<number, HTMLElement>();
  private spare: HTMLElement[] = [];
  private cols = 1;
  private cellW = 0;
  private cellH = 0;
  private gapX = 2;
  private gapY = 2;
  private offsetX = PAD;
  private thumb = 144;
  private mode: ViewMode = "lg";
  private scrollIdle = true;
  private idleTimer: number | undefined;
  private raf = 0;
  selected = -1;
  /** 여러 개 고르기 (Ctrl/Shift+클릭, Ctrl+A) */
  private marks = new Set<number>();
  private anchor = -1;

  constructor(scroll: HTMLElement, private ev: GridEvents) {
    this.scroll = scroll;
    this.spacer = document.createElement("div");
    this.spacer.className = "grid-spacer";
    scroll.append(this.spacer);

    scroll.addEventListener("scroll", () => {
      this.scrollIdle = false;
      clearTimeout(this.idleTimer);
      this.idleTimer = window.setTimeout(() => { this.scrollIdle = true; this.loadVisibleThumbs(); }, 90);
      this.schedule();
    }, { passive: true });
    new ResizeObserver(() => {
      const before = `${this.cols}|${this.cellW}`;
      this.layout();
      if (`${this.cols}|${this.cellW}` !== before) this.rebuild();
      this.render(true);
    }).observe(scroll);

    scroll.addEventListener("mousedown", (e) => {
      const i = this.indexAt(e.target);
      if (e.button === 2) {
        // 고른 것들 위에서 오른쪽 클릭하면 선택을 유지
        if (i >= 0 && this.marks.has(i)) { this.focusIndex(i); return; }
        this.select(i, false);
      } else if (e.button === 0) {
        if (i >= 0 && e.ctrlKey) this.toggle(i);
        else if (i >= 0 && e.shiftKey) this.select(i, false, true);
        else this.select(i, false);
      }
    });
    scroll.addEventListener("dblclick", (e) => {
      const i = this.indexAt(e.target);
      if (i >= 0) this.ev.open(this.items[i], i);
    });
    scroll.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const i = this.indexAt(e.target);
      this.ev.context(i >= 0 ? this.items[i] : null, i, e.clientX, e.clientY);
    });
  }

  private indexAt(target: EventTarget | null): number {
    const cell = (target as HTMLElement)?.closest?.(".cell") as HTMLElement | null;
    return cell ? Number(cell.dataset.idx) : -1;
  }

  get entries() { return this.items; }
  get current(): Entry | null { return this.items[this.selected] ?? null; }
  get viewMode() { return this.mode; }

  setItems(items: Entry[], selectPath?: string | null) {
    this.items = items;
    this.selected = -1;
    this.marks.clear();
    this.anchor = -1;
    this.layout();
    this.rebuild();
    if (selectPath) {
      const i = items.findIndex((e) => e.path === selectPath);
      if (i >= 0) this.select(i, true);
    } else {
      this.scroll.scrollTop = 0;
    }
    this.render(true);
    if (this.selected < 0) this.ev.select(null, -1);
  }

  /** 보기 모드와 (아이콘 모드일 때) 썸네일 크기 */
  setView(mode: ViewMode, thumb: number) {
    const anchor = this.selected;
    this.mode = mode;
    this.thumb = thumb;
    this.scroll.dataset.view = mode;
    this.layout();
    this.rebuild();
    if (anchor >= 0) this.ensureVisible(anchor);
    this.render(true);
  }

  private rebuild() {
    for (const el of this.cells.values()) this.recycle(el);
    this.cells.clear();
  }

  private layout() {
    const w = this.scroll.clientWidth - PAD * 2;
    switch (this.mode) {
      case "details":
        this.cellW = Math.max(200, w);
        this.cellH = 30;
        this.gapX = 0; this.gapY = 0;
        break;
      case "sm":
        this.cellW = 248;
        this.cellH = 30;
        this.gapX = 4; this.gapY = 0;
        break;
      case "tiles":
        this.cellW = 288;
        this.cellH = 68;
        this.gapX = 4; this.gapY = 4;
        break;
      default:
        // 탐색기처럼 촘촘하게: 썸네일 + 위아래 여백 + 이름 두 줄
        this.cellW = this.thumb + 16;
        this.cellH = this.thumb + 16 + 34;
        this.gapX = 2; this.gapY = 2;
    }
    this.cols = Math.max(1, Math.floor((w + this.gapX) / (this.cellW + this.gapX)));
    this.offsetX = PAD;
    const rows = Math.ceil(this.items.length / this.cols);
    this.spacer.style.height = `${rows * (this.cellH + this.gapY) + PAD * 2}px`;
    this.scroll.style.setProperty("--thumb", `${this.thumb}px`);
  }

  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(false); });
  }

  private recycle(el: HTMLElement) {
    el.remove();
    if (this.spare.length < 300) this.spare.push(el);
  }

  private render(loadNow: boolean) {
    const rowH = this.cellH + this.gapY;
    const top = this.scroll.scrollTop - PAD;
    const first = Math.max(0, Math.floor(top / rowH) - 2) * this.cols;
    const last = Math.min(this.items.length, (Math.ceil((top + this.scroll.clientHeight) / rowH) + 2) * this.cols);

    for (const [i, el] of this.cells) {
      if (i < first || i >= last) { this.recycle(el); this.cells.delete(i); }
    }
    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      if (this.cells.has(i)) continue;
      const el = this.makeCell(i);
      this.cells.set(i, el);
      frag.append(el);
    }
    this.spacer.append(frag);
    if (loadNow || this.scrollIdle) this.loadVisibleThumbs();
  }

  private makeCell(i: number): HTMLElement {
    const e = this.items[i];
    const el = this.spare.pop() ?? document.createElement("div");
    el.className = `cell v-${this.mode}` + (this.marks.has(i) ? " sel" : "") + (i === this.selected ? " cur" : "");
    el.dataset.idx = String(i);
    el.dataset.kind = e.kind;
    el.title = e.name;
    const row = Math.floor(i / this.cols), col = i % this.cols;
    el.style.transform = `translate(${this.offsetX + col * (this.cellW + this.gapX)}px, ${PAD + row * (this.cellH + this.gapY)}px)`;
    el.style.width = `${this.cellW}px`;
    el.style.height = `${this.cellH}px`;

    const set = (sel: string, text: string) => { (el.querySelector(sel) as HTMLElement).textContent = text; };
    let wantThumb = false;
    switch (this.mode) {
      case "details":
        el.innerHTML = `<span class="c-name"><span class="row-ic">${smallIcon(e.kind, e.ext)}</span><span class="name"></span></span><span class="c-date"></span><span class="c-type"></span><span class="c-size"></span>`;
        set(".name", e.name);
        set(".c-date", formatDate(e.mtime));
        set(".c-type", typeLabel(e));
        set(".c-size", e.is_dir ? "" : formatSize(e.size));
        break;
      case "sm":
        el.innerHTML = `<span class="row-ic">${smallIcon(e.kind, e.ext)}</span><span class="name"></span>`;
        set(".name", e.name);
        break;
      case "tiles":
        el.innerHTML = `<div class="thumb">${fileBadge(e.kind, e.ext)}</div><div class="tile-text"><span class="name"></span><span class="sub t1"></span><span class="sub t2"></span></div>`;
        set(".name", e.name);
        set(".t1", typeLabel(e));
        set(".t2", e.is_dir ? formatDate(e.mtime) : formatSize(e.size));
        wantThumb = true;
        break;
      default:
        el.innerHTML = `<div class="thumb">${fileBadge(e.kind, e.ext)}</div><div class="label"></div>`;
        set(".label", e.name);
        wantThumb = true;
    }
    el.dataset.thumb = wantThumb && THUMB_KINDS.has(e.kind) ? "want" : "none";
    return el;
  }

  /** 스크롤이 멈췄을 때 보이는 칸들의 썸네일을 요청한다 */
  private loadVisibleThumbs() {
    const dpr = window.devicePixelRatio || 1;
    const px = this.mode === "tiles" ? 48 : this.thumb;
    const size = clamp(Math.ceil((px * dpr) / 64) * 64, 64, 768);
    for (const [i, el] of this.cells) {
      if (el.dataset.thumb !== "want") continue;
      el.dataset.thumb = "loading";
      const e = this.items[i];
      const img = new Image();
      img.decoding = "async";
      img.draggable = false;
      img.alt = "";
      img.onload = () => {
        if (el.dataset.idx !== String(i) || !el.isConnected) return;
        el.dataset.thumb = "ok";
        el.querySelector(".thumb")?.append(img);
        el.classList.add("has-thumb");
      };
      img.onerror = () => { if (el.dataset.idx === String(i)) el.dataset.thumb = "none"; };
      img.src = e.ext === "svg" ? fileUrl(e.path) : thumbUrl(e.path, size, e.mtime);
    }
  }

  /** 하나를 고른다. extend면 기준점부터 여기까지 (Shift) */
  select(i: number, ensure = true, extend = false) {
    if (i >= this.items.length) i = this.items.length - 1;
    if (extend && this.anchor >= 0 && i >= 0) {
      this.marks.clear();
      const [a, b] = this.anchor < i ? [this.anchor, i] : [i, this.anchor];
      for (let k = a; k <= b; k++) this.marks.add(k);
    } else {
      if (this.selected === i && this.marks.size <= 1) return;
      this.marks.clear();
      if (i >= 0) this.marks.add(i);
      this.anchor = i;
    }
    this.focusIndex(i, ensure);
  }

  /** Ctrl+클릭: 하나를 더하거나 뺀다 */
  toggle(i: number) {
    if (this.marks.has(i)) this.marks.delete(i);
    else this.marks.add(i);
    this.anchor = i;
    this.focusIndex(i, false);
  }

  selectAll() {
    this.marks = new Set(this.items.map((_, k) => k));
    this.focusIndex(Math.max(0, this.selected), false);
  }

  private focusIndex(i: number, ensure = false) {
    this.selected = i;
    for (const [k, el] of this.cells) {
      el.classList.toggle("sel", this.marks.has(k));
      el.classList.toggle("cur", k === i);
    }
    if (ensure && i >= 0) this.ensureVisible(i);
    this.ev.select(this.items[i] ?? null, i);
  }

  /** 고른 항목들 (목록 순서) */
  selection(): Entry[] {
    return [...this.marks].sort((a, b) => a - b).map((k) => this.items[k]).filter(Boolean);
  }

  ensureVisible(i: number) {
    const rowH = this.cellH + this.gapY;
    const y = PAD + Math.floor(i / this.cols) * rowH;
    const st = this.scroll.scrollTop, ch = this.scroll.clientHeight;
    if (y < st) this.scroll.scrollTop = y - PAD;
    else if (y + this.cellH > st + ch) this.scroll.scrollTop = y + this.cellH - ch + PAD;
  }

  focus() { this.scroll.focus({ preventScroll: true }); }

  /** 키보드 탐색. 처리했으면 true */
  key(e: KeyboardEvent): boolean {
    const n = this.items.length;
    if (!n) return false;
    const cur = Math.max(0, this.selected);
    const pageRows = Math.max(1, Math.floor(this.scroll.clientHeight / (this.cellH + this.gapY)));
    let next = -1;
    switch (e.key) {
      case "ArrowRight": next = this.selected < 0 ? 0 : this.cols === 1 ? cur : cur + 1; break;
      case "ArrowLeft": next = this.cols === 1 ? cur : cur - 1; break;
      case "ArrowDown": next = this.selected < 0 ? 0 : cur + this.cols; break;
      case "ArrowUp": next = cur - this.cols; break;
      case "PageDown": next = cur + this.cols * pageRows; break;
      case "PageUp": next = cur - this.cols * pageRows; break;
      case "Home": next = 0; break;
      case "End": next = n - 1; break;
      case "Enter":
        if (this.selected >= 0) this.ev.open(this.items[this.selected], this.selected);
        return true;
      default: {
        // 첫 글자로 찾기
        if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== " ") {
          const ch = e.key.toLocaleLowerCase();
          for (let k = 1; k <= n; k++) {
            const j = (cur + k) % n;
            if (this.items[j].name.toLocaleLowerCase().startsWith(ch)) { next = j; break; }
          }
          if (next < 0) return false;
        } else return false;
      }
    }
    const nav = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"].includes(e.key);
    this.select(clamp(next, 0, n - 1), true, e.shiftKey && nav);
    return true;
  }

  /** Ctrl+휠: 탐색기처럼 크기/보기 모드를 바꾼다 */
  onZoomWheel(handler: (up: boolean) => void) {
    this.scroll.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      handler(e.deltaY < 0);
    }, { passive: false });
  }
}
