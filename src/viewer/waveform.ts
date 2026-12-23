// 오디오 전체 파형 — 확대/축소 · 스크롤 · 시간 눈금 · 전체 미리보기 띠.
// 분석은 Rust가 백그라운드에서 파일 앞부분부터 하고 0.25초마다 결과를 보낸다.
// 그래서 재생은 바로 되고, 파형은 분석된 앞부분부터 채워진다.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { icon } from "../icons";
import { h } from "../util";

interface Chunk { id: number; dt: number; total: number; offset: number; data: number[]; done: boolean }

/** 받는 대로 커지는 여러 단계 파형: levels[0]이 가장 세밀, 위로 갈수록 4배씩 거칠다 */
class Peaks {
  levels: Float32Array[] = [new Float32Array(4096)];
  len = 0;
  dt = 0.01;
  total = 0;
  top = 0;
  done = false;

  add(offset: number, data: number[]) {
    const end = offset + data.length;
    if (end > this.levels[0].length) this.grow(Math.max(end, this.levels[0].length * 2));
    const f = this.levels[0];
    for (let i = 0; i < data.length; i++) {
      f[offset + i] = data[i];
      if (data[i] > this.top) this.top = data[i];
    }
    this.len = Math.max(this.len, end);
    // 거친 단계들도 바뀐 부분만 다시 계산
    let a = offset, b = end;
    for (let k = 1; k < this.levels.length; k++) {
      const src = this.levels[k - 1], dst = this.levels[k];
      a = Math.floor(a / 4); b = Math.ceil(b / 4);
      for (let i = a; i < Math.min(b, dst.length); i++) {
        let m = 0;
        for (let j = i * 4; j < Math.min(src.length, i * 4 + 4); j++) if (src[j] > m) m = src[j];
        dst[i] = m;
      }
    }
  }

  private grow(cap: number) {
    const f = new Float32Array(cap);
    f.set(this.levels[0].subarray(0, this.len));
    this.levels = [f];
    while (this.levels[this.levels.length - 1].length > 2000) {
      const src = this.levels[this.levels.length - 1];
      const dst = new Float32Array(Math.ceil(src.length / 4));
      for (let i = 0; i < dst.length; i++) {
        let m = 0;
        for (let j = i * 4; j < Math.min(src.length, i * 4 + 4); j++) if (src[j] > m) m = src[j];
        dst[i] = m;
      }
      this.levels.push(dst);
    }
  }

  /** 구간 [i0, i1) (가장 세밀한 단계 기준)의 최댓값, 알맞은 단계를 골라 빠르게 */
  max(i0: number, i1: number): number {
    i1 = Math.min(i1, this.len);
    if (i1 <= i0) return -1; // 아직 분석 안 됨
    let k = 0;
    while (k + 1 < this.levels.length && (i1 - i0) / 4 ** (k + 1) >= 2) k++;
    const arr = this.levels[k], s = 4 ** k;
    let m = 0;
    for (let i = Math.floor(i0 / s); i < Math.ceil(i1 / s); i++) if (arr[i] > m) m = arr[i];
    return m;
  }

  /** 조용한 곡도 보기 좋게 정규화 (살짝 눌러서 작은 소리도 보이게) */
  norm(v: number) { return this.top > 0 ? Math.pow(v / this.top, 0.8) : 0; }
}

function clock(sec: number, fine = false): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = sec % 60, m = Math.floor(sec / 60) % 60, hh = Math.floor(sec / 3600);
  const ss = fine ? (s < 10 ? "0" : "") + s.toFixed(1) : String(Math.floor(s)).padStart(2, "0");
  return hh ? `${hh}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** 눈금 간격(초): 화면에 10개 이하로 보이게 */
function niceStep(span: number): number {
  const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  return steps.find((s) => span / s <= 10) ?? 7200;
}

export interface Waveform {
  el: HTMLElement;
  destroy(): void;
  /** 분석을 다시 시작 (헤더 없는 PCM의 표본율·채널을 바꿨을 때) */
  restart(raw?: { rate: number; channels: number }): void;
  zoom(factor: number): void;
  fitAll(): void;
}

export function waveform(media: HTMLMediaElement, path: string, raw?: { rate: number; channels: number }): Waveform {
  const canvas = h("canvas", { class: "wf-canvas" }) as HTMLCanvasElement;
  const over = h("canvas", { class: "wf-over" }) as HTMLCanvasElement;
  const tip = h("div", { class: "wf-tip" });
  const prog = h("span", { class: "wf-prog" });
  const zoomLabel = h("span", { class: "wf-zl" });
  const zbtn = (ic: string, title: string, fn: () => void) => h("button", { class: "wf-zb", title, html: icon(ic, 16), onclick: fn });
  const tools = h("div", { class: "wf-tools" },
    zbtn("zoomOut", `${t.zoomOut} (-)`, () => api.zoom(1 / 2)),
    zoomLabel,
    zbtn("zoomIn", `${t.zoomIn} (+)`, () => api.zoom(2)),
    zbtn("fit", `${t.fit} (0)`, () => api.fitAll()),
  );
  const main = h("div", { class: "wf-main" }, canvas, tip);
  const el = h("div", { class: "waveform" }, main, over, h("div", { class: "wf-top" }, prog, tools));
  const g = canvas.getContext("2d")!;
  const go = over.getContext("2d")!;
  let peaks = new Peaks();
  let jobId = -1;
  let hoverX = -1;
  let raf = 0;
  let pendingDraw = 0;
  let dead = false;
  let unlisten: UnlistenFn[] = [];
  // 보이는 구간 (전체 길이에 대한 비율)
  let start = 0, span = 1;
  let manualUntil = 0;

  /** 화면에 쓸 전체 길이(초): 재생기가 알면 그것, 아니면 분석 정보 */
  const total = () => {
    if (isFinite(media.duration) && media.duration > 0) return media.duration;
    return peaks.total || peaks.len * peaks.dt;
  };
  const maxZoom = () => Math.max(1, (total() / peaks.dt) / 400);
  const clampView = () => {
    span = Math.min(1, Math.max(1 / maxZoom(), span));
    start = Math.min(1 - span, Math.max(0, start));
  };
  const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fitCanvas = (c: HTMLCanvasElement) => {
    const dpr = devicePixelRatio || 1;
    const W = Math.max(1, Math.round(c.clientWidth * dpr)), H = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    return { W, H, dpr };
  };
  /** 비율 구간 [a, b)의 값: -1이면 아직 분석 안 됨 */
  const valueAt = (a: number, b: number) => {
    const D = total();
    if (!D) return -1;
    const v = peaks.max(Math.floor((a * D) / peaks.dt), Math.ceil((b * D) / peaks.dt));
    return v < 0 ? -1 : peaks.norm(v);
  };

  const drawOverview = (accent: string, muted: string, played: number) => {
    if (span >= 0.999) return;
    const { W, H, dpr } = fitCanvas(over);
    go.clearRect(0, 0, W, H);
    const n = Math.floor(W / (2 * dpr));
    for (let i = 0; i < n; i++) {
      const a = i / n, b = (i + 1) / n;
      const v = valueAt(a, b);
      if (v < 0) continue;
      const hh = Math.max(dpr, v * H * 0.8);
      go.fillStyle = (a + b) / 2 <= played ? accent : muted;
      go.globalAlpha = 0.55;
      go.fillRect(i * 2 * dpr, (H - hh) / 2, dpr * 1.2, hh);
    }
    go.globalAlpha = 1;
    const x = start * W, w = Math.max(4 * dpr, span * W);
    go.fillStyle = accent;
    go.globalAlpha = 0.16;
    go.fillRect(x, 0, w, H);
    go.globalAlpha = 1;
    go.strokeStyle = accent;
    go.lineWidth = 1.5 * dpr;
    go.strokeRect(x + dpr, dpr, w - 2 * dpr, H - 2 * dpr);
  };

  const draw = () => {
    pendingDraw = 0;
    const { W, H, dpr } = fitCanvas(canvas);
    g.clearRect(0, 0, W, H);
    const z = 1 / span;
    zoomLabel.textContent = `×${z >= 10 ? Math.round(z) : z.toFixed(1).replace(/\.0$/, "")}`;
    el.classList.toggle("zoomed", span < 0.999);
    const accent = css("--accent") || "#f29a1f";
    const muted = css("--muted") || "#888";
    const text = css("--text") || "#fff";
    const D = total();
    const played = D ? media.currentTime / D : 0;

    // 시간 눈금
    const ruler = 16 * dpr;
    if (D) {
      const step = niceStep(D * span);
      g.fillStyle = muted;
      g.font = `${10 * dpr}px sans-serif`;
      g.textBaseline = "top";
      const t0 = Math.ceil((start * D) / step) * step;
      for (let s = t0; s <= (start + span) * D + 1e-9; s += step) {
        const x = ((s / D - start) / span) * W;
        g.globalAlpha = 0.35;
        g.fillRect(Math.round(x), 0, Math.max(1, dpr), 5 * dpr);
        g.globalAlpha = 0.8;
        g.fillText(clock(s, step < 1), x + 3 * dpr, 0);
      }
      g.globalAlpha = 1;
    }

    // 파형 막대 (아직 분석 안 된 곳은 흐린 점선)
    const bar = 2 * dpr, gap = 1 * dpr, n = Math.floor(W / (bar + gap));
    const mid = ruler + (H - ruler) / 2, room = (H - ruler) * 0.9;
    for (let i = 0; i < n; i++) {
      const a = start + (span * i) / n, b = start + (span * (i + 1)) / n;
      const x = i * (bar + gap);
      const v = valueAt(a, b);
      if (v < 0) {
        if (i % 3 === 0) {
          g.fillStyle = muted;
          g.globalAlpha = 0.3;
          g.fillRect(x, mid - dpr / 2, bar, Math.max(1, dpr));
        }
        continue;
      }
      const hh = Math.max(1.5 * dpr, v * room);
      const isPlayed = (a + b) / 2 <= played;
      const isHover = hoverX >= 0 && x <= hoverX * dpr;
      g.fillStyle = isPlayed ? accent : muted;
      g.globalAlpha = isPlayed ? 1 : isHover ? 0.75 : 0.42;
      g.beginPath();
      g.roundRect(x, mid - hh / 2, bar, hh, bar / 2);
      g.fill();
    }
    g.globalAlpha = 1;
    if (D && played >= start && played <= start + span) {
      g.fillStyle = text;
      g.fillRect(Math.round(((played - start) / span) * W) - dpr / 2, ruler, Math.max(1, dpr), H - ruler);
    }
    drawOverview(accent, muted, played);
  };
  const schedule = () => { if (!pendingDraw && !raf) pendingDraw = requestAnimationFrame(draw); };

  const loop = () => {
    // 재생 위치가 화면 밖으로 나가면 따라간다 (직접 스크롤·확대한 직후 3초는 멈춤)
    const D = total();
    if (D && span < 1 && Date.now() > manualUntil) {
      const p = media.currentTime / D;
      if (p > start + span * 0.98 || p < start) { start = p - span * 0.05; clampView(); }
    }
    draw();
    raf = media.paused ? 0 : requestAnimationFrame(loop);
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
  for (const ev of ["play", "timeupdate", "seeked", "durationchange", "loadedmetadata"]) media.addEventListener(ev, kick);
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);

  const fracAt = (clientX: number) => {
    const r = canvas.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return { local: f, x: clientX - r.left, frac: start + f * span };
  };
  canvas.addEventListener("pointermove", (e) => {
    const { x, frac } = fracAt(e.clientX);
    hoverX = x;
    tip.textContent = clock(frac * total(), total() * span < 60);
    tip.style.left = `${x}px`;
    el.classList.add("hover");
    if (canvas.hasPointerCapture(e.pointerId) && total()) media.currentTime = frac * total();
    schedule();
  });
  canvas.addEventListener("pointerleave", () => { hoverX = -1; el.classList.remove("hover"); schedule(); });
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (total()) media.currentTime = fracAt(e.clientX).frac * total();
    kick();
  });
  // 휠: 커서 위치를 중심으로 확대/축소. Shift+휠 또는 가로 밀기: 스크롤
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      start += ((e.shiftKey ? e.deltaY : e.deltaX) / canvas.clientWidth) * span;
    } else {
      const { local, frac } = fracAt(e.clientX);
      span *= e.deltaY < 0 ? 0.8 : 1.25;
      clampView();
      start = frac - local * span;
    }
    manualUntil = Date.now() + 3000;
    clampView();
    schedule();
  }, { passive: false });
  // 아래 띠: 누른 곳으로 보기 구간 이동, 끌어서 스크롤
  const overMove = (e: PointerEvent) => {
    const r = over.getBoundingClientRect();
    start = (e.clientX - r.left) / r.width - span / 2;
    clampView();
    manualUntil = Date.now() + 3000;
    schedule();
  };
  over.addEventListener("pointerdown", (e) => { over.setPointerCapture(e.pointerId); overMove(e); });
  over.addEventListener("pointermove", (e) => { if (over.hasPointerCapture(e.pointerId)) overMove(e); });
  over.addEventListener("wheel", (e) => {
    e.preventDefault();
    start += ((e.deltaY + e.deltaX) / over.clientWidth) * 0.5;
    clampView();
    manualUntil = Date.now() + 3000;
    schedule();
  }, { passive: false });

  // ───── 백그라운드 분석 결과 받기 ─────
  const begin = async (r?: { rate: number; channels: number }) => {
    peaks = new Peaks();
    prog.textContent = t.waveLoading;
    el.classList.add("analyzing");
    el.hidden = false;
    schedule();
    jobId = await invoke<number>("audio_peaks", { path, rawRate: r?.rate ?? null, rawChannels: r?.channels ?? null }).catch(() => -1);
  };
  (async () => {
    unlisten.push(await listen<Chunk>("audio-peaks", (ev) => {
      const c = ev.payload;
      if (dead || c.id !== jobId) return;
      peaks.dt = c.dt;
      if (c.total) peaks.total = c.total;
      peaks.add(c.offset, c.data);
      const D = total();
      const pct = D ? Math.min(99, Math.floor(((peaks.len * peaks.dt) / D) * 100)) : 0;
      prog.textContent = c.done ? "" : `${t.waveLoading} ${pct}%`;
      if (c.done) { peaks.done = true; el.classList.remove("analyzing"); }
      clampView();
      schedule();
    }));
    unlisten.push(await listen<number>("audio-peaks-error", (ev) => {
      // 분석할 수 없는 형식(압축 파일 안 등)이면 파형 없이 재생만
      if (!dead && ev.payload === jobId && !peaks.len) el.hidden = true;
    }));
    if (!dead) begin(raw);
  })();

  const api: Waveform = {
    el,
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pendingDraw);
      ro.disconnect();
      unlisten.forEach((u) => u());
      invoke("audio_peaks_cancel").catch(() => {});
    },
    restart(r) { begin(r); },
    zoom(factor) {
      // 재생 위치(보이면) 또는 화면 가운데를 중심으로
      const D = total();
      const p = D ? media.currentTime / D : NaN;
      const center = p >= start && p <= start + span ? p : start + span / 2;
      const local = (center - start) / span;
      span /= factor;
      clampView();
      start = center - local * span;
      manualUntil = Date.now() + 3000;
      clampView();
      schedule();
    },
    fitAll() { start = 0; span = 1; schedule(); },
  };
  return api;
}
