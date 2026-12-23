// 이미지 뷰어: 확대/축소(커서 기준), 드래그 이동, 회전, 창 맞춤, 미리 디코딩

import { imageSrc, type Entry } from "../api";
import { settings } from "../settings";
import { t } from "../i18n";
import { clamp, h } from "../util";
import { icon } from "../icons";
import type { SubViewer, ViewerContext, ZoomControls } from "./types";

/** 이웃 이미지를 미리 디코딩해 두는 캐시 */
const cache = new Map<string, HTMLImageElement>();
const CACHE_MAX = 6;

function keyOf(e: Entry) { return `${e.path}|${e.mtime}`; }

export function preloadImage(e: Entry) {
  const k = keyOf(e);
  if (cache.has(k)) return;
  const img = new Image();
  img.decoding = "async";
  img.src = imageSrc(e);
  img.decode().catch(() => {});
  cache.set(k, img);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

export function forgetImage(path: string) {
  for (const k of [...cache.keys()]) if (k.startsWith(path + "|")) cache.delete(k);
}

export class ImageViewer implements SubViewer, ZoomControls {
  private wrap: HTMLElement;
  private img: HTMLImageElement | null = null;
  private w = 0;
  private h = 0;
  private cx = 0;
  private cy = 0;
  private rot = 0;
  private fitMode = true;
  scale = 1;
  private ro: ResizeObserver;
  private dead = false;
  private drag: { x: number; y: number; cx: number; cy: number } | null = null;

  zoom: ZoomControls = this;

  constructor(private ctx: ViewerContext) {
    this.wrap = h("div", { class: "img-stage" });
    ctx.stage.append(this.wrap);
    this.ro = new ResizeObserver(() => { if (this.fitMode) this.fit(); else this.apply(); });
    this.ro.observe(this.wrap);
    this.bind();
    this.load();
  }

  private async load() {
    const e = this.ctx.entry;
    const k = keyOf(e);
    let img = cache.get(k);
    if (!img) {
      img = new Image();
      img.decoding = "async";
      img.src = imageSrc(e);
      cache.set(k, img);
    }
    const spinner = window.setTimeout(() => this.wrap.classList.add("loading"), 160);
    try {
      await img.decode();
    } catch {
      if (!img.complete || img.naturalWidth === 0) {
        clearTimeout(spinner);
        if (!this.dead) this.fail();
        cache.delete(k);
        return;
      }
    }
    clearTimeout(spinner);
    if (this.dead) return;
    this.wrap.classList.remove("loading");
    img.className = "main-img";
    img.draggable = false;
    this.img = img;
    this.w = img.naturalWidth || 800;
    this.h = img.naturalHeight || 600;
    this.wrap.append(img);
    this.fit();
    this.ctx.changed();
  }

  private fail() {
    this.wrap.classList.remove("loading");
    this.wrap.append(h("div", { class: "empty-msg" },
      h("div", { class: "empty-ic", html: icon("image", 44, 1.4) }),
      h("div", { class: "empty-title", text: t.cantOpenImage }),
      h("div", { class: "empty-sub", text: t.cantOpenImageSub }),
    ));
  }

  private get box() {
    const r = this.wrap.getBoundingClientRect();
    return { w: r.width, h: r.height, x: r.left, y: r.top };
  }

  private get rotated() { return this.rot % 180 !== 0; }

  private apply() {
    if (!this.img) return;
    const s = this.scale;
    this.img.style.width = `${this.w}px`;
    this.img.style.height = `${this.h}px`;
    this.img.style.transform =
      `translate(${this.cx - this.w / 2}px, ${this.cy - this.h / 2}px) rotate(${this.rot}deg) scale(${s})`;
    // 크게 확대하면 픽셀을 또렷하게
    this.img.style.imageRendering = s >= 4 ? "pixelated" : "auto";
    this.wrap.classList.toggle("pannable", this.canPan());
  }

  private canPan() {
    const b = this.box;
    const bw = (this.rotated ? this.h : this.w) * this.scale;
    const bh = (this.rotated ? this.w : this.h) * this.scale;
    return bw > b.w + 1 || bh > b.h + 1;
  }

  /** 이미지가 화면 밖으로 사라지지 않게 위치 보정 */
  private constrain() {
    const b = this.box;
    const bw = (this.rotated ? this.h : this.w) * this.scale;
    const bh = (this.rotated ? this.w : this.h) * this.scale;
    this.cx = bw <= b.w ? b.w / 2 : clamp(this.cx, b.w - bw / 2, bw / 2);
    this.cy = bh <= b.h ? b.h / 2 : clamp(this.cy, b.h - bh / 2, bh / 2);
  }

  fit() {
    if (!this.img) return;
    const b = this.box;
    const bw = this.rotated ? this.h : this.w;
    const bh = this.rotated ? this.w : this.h;
    // 큰 이미지만 줄이고, 작은 이미지는 원래 크기로
    this.scale = Math.min(1, (b.w - 2) / bw, (b.h - 2) / bh);
    this.cx = b.w / 2;
    this.cy = b.h / 2;
    this.fitMode = true;
    this.apply();
    this.ctx.changed();
  }

  actual() { this.zoomTo(1); }

  zoomBy(f: number, px?: number, py?: number) { this.zoomTo(this.scale * f, px, py); }

  private zoomTo(s: number, px?: number, py?: number) {
    if (!this.img) return;
    const b = this.box;
    px ??= b.w / 2;
    py ??= b.h / 2;
    const ns = clamp(s, 0.02, 40);
    this.cx = px - (px - this.cx) * (ns / this.scale);
    this.cy = py - (py - this.cy) * (ns / this.scale);
    this.scale = ns;
    this.fitMode = false;
    this.constrain();
    this.apply();
    this.ctx.changed();
  }

  rotate(deg: number) {
    this.rot = (this.rot + deg + 360) % 360;
    this.fit();
  }

  private bind() {
    this.wrap.addEventListener("wheel", (e) => {
      e.preventDefault();
      const zoomWheel = e.ctrlKey || settings.wheel === "zoom";
      if (zoomWheel) {
        const b = this.box;
        this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - b.x, e.clientY - b.y);
      } else if (Math.abs(e.deltaY) > 2) {
        e.deltaY > 0 ? this.ctx.next() : this.ctx.prev();
      }
    }, { passive: false });

    this.wrap.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.canPan()) return;
      this.drag = { x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy };
      this.wrap.setPointerCapture(e.pointerId);
      this.wrap.classList.add("dragging");
    });
    this.wrap.addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      this.cx = this.drag.cx + (e.clientX - this.drag.x);
      this.cy = this.drag.cy + (e.clientY - this.drag.y);
      this.constrain();
      this.apply();
    });
    const end = () => { this.drag = null; this.wrap.classList.remove("dragging"); };
    this.wrap.addEventListener("pointerup", end);
    this.wrap.addEventListener("pointercancel", end);

    this.wrap.addEventListener("dblclick", (e) => {
      const b = this.box;
      if (this.fitMode && this.scale < 1) this.zoomTo(1, e.clientX - b.x, e.clientY - b.y);
      else this.fit();
    });
  }

  key(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    switch (e.key) {
      case "+": case "=": this.zoomBy(1.25); return true;
      case "-": case "_": this.zoomBy(0.8); return true;
      case "0": case "*": this.fit(); return true;
      case "1": this.actual(); return true;
      case "r": this.rotate(90); return true;
      case "R": this.rotate(-90); return true;
      case "ArrowUp": case "ArrowDown":
        if (this.canPan()) { this.cy += e.key === "ArrowUp" ? 80 : -80; this.constrain(); this.apply(); return true; }
        return false;
    }
    return false;
  }

  status() {
    return this.img ? `${this.w.toLocaleString()} × ${this.h.toLocaleString()}` : "";
  }

  destroy() {
    this.dead = true;
    this.ro.disconnect();
    if (this.img) {
      this.img.remove();
      this.img.style.transform = "";
    }
    this.wrap.remove();
  }
}
