// 동영상과 오디오 (오디오는 주파수 막대 시각화 포함)

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import mpegts from "mpegts.js";
import { api, fileUrl, pcmUrl, thumbUrl } from "../api";
import { t } from "../i18n";
import { icon, KIND_COLOR } from "../icons";
import { saveSettings, settings } from "../settings";
import { showMenu, toast } from "../ui/overlay";
import { formatSize, h } from "../util";
import type { SubViewer, ViewerContext } from "./types";
import { waveform, type Waveform } from "./waveform";

// ───────────── 재생 막대 (배속 포함) ─────────────
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
const speedText = (r: number) => (r === 1 ? t.speedNormal : `${r}×`);

function clock(sec: number): string {
  if (!isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, hh = Math.floor(sec / 3600);
  return hh ? `${hh}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Aleph 재생 막대: 재생/일시정지, 시간, 이동, 음량, 배속.
 * overlay면 화면 위에 떠 있다가 가만히 있으면 숨는다 (동영상).
 */
export function mediaBar(media: HTMLMediaElement, overlay: boolean, knownDuration: () => number | null): HTMLElement {
  const play = h("button", { class: "mb-btn", title: `${t.playPause} (Space)` });
  const time = h("span", { class: "mb-time" });
  const seek = h("input", { class: "mb-seek", type: "range", min: "0", max: "1000", step: "1", value: "0" }) as HTMLInputElement;
  // 재생 속도: 아이콘 + 현재 배속 + ▲ (누르면 목록)
  const speed = h("button", { class: "mb-speed", title: `${t.speed} (< >)` });
  // 음량: 음소거 버튼 + 막대 + 숫자(%)
  const vol = h("button", { class: "mb-btn", title: `${t.mute} (M)` });
  const volume = h("input", { class: "mb-vol", type: "range", min: "0", max: "100", step: "1", title: t.volume }) as HTMLInputElement;
  const volNum = h("span", { class: "mb-vol-num" });
  const volGroup = h("div", { class: "mb-vol-group" }, vol, volume, volNum);
  const bar = h("div", { class: `media-bar${overlay ? " overlay" : ""}` },
    play, time, seek, h("span", { class: "mb-sep" }), speed, h("span", { class: "mb-sep" }), volGroup);

  const duration = () => (isFinite(media.duration) && media.duration > 0 ? media.duration : knownDuration() ?? 0);
  let dragging = false;
  const paint = () => {
    play.innerHTML = icon(media.paused ? "play" : "pause", 20, true);
    const d = duration();
    time.textContent = `${clock(media.currentTime)} / ${clock(d)}`;
    if (!dragging && d) seek.value = String(Math.round((media.currentTime / d) * 1000));
    seek.style.setProperty("--p", String(Number(seek.value) / 1000));
    const silent = media.muted || media.volume === 0;
    vol.innerHTML = icon(silent ? "mute" : "volume", 20);
    const pct = Math.round((media.muted ? 0 : media.volume) * 100);
    volume.value = String(pct);
    volume.style.setProperty("--p", String(pct / 100));
    volNum.textContent = String(pct);
    volGroup.title = media.muted ? `${t.volume}: ${t.mute}` : `${t.volume}: ${pct}%`;
    speed.innerHTML = `${icon("speed", 16)}<span>${media.playbackRate}×</span>${icon("chevronUp", 10)}`;
    speed.classList.toggle("on", media.playbackRate !== 1);
  };
  for (const ev of ["timeupdate", "play", "pause", "volumechange", "ratechange", "loadedmetadata", "durationchange"]) {
    media.addEventListener(ev, paint);
  }
  media.addEventListener("loadedmetadata", () => {
    media.defaultPlaybackRate = settings.playbackRate;
    media.playbackRate = settings.playbackRate;
  });
  play.onclick = () => (media.paused ? media.play() : media.pause());
  seek.addEventListener("input", () => {
    dragging = true;
    seek.style.setProperty("--p", String(Number(seek.value) / 1000));
    time.textContent = `${clock((Number(seek.value) / 1000) * duration())} / ${clock(duration())}`;
  });
  seek.addEventListener("change", () => {
    dragging = false;
    const d = duration();
    if (d) media.currentTime = (Number(seek.value) / 1000) * d;
  });
  vol.onclick = () => { media.muted = !media.muted; };
  volume.addEventListener("input", () => { media.muted = false; media.volume = Number(volume.value) / 100; });
  // 음량 위에서 휠 = 5%씩
  volGroup.addEventListener("wheel", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const cur = media.muted ? 0 : Math.round(media.volume * 100);
    const next = Math.max(0, Math.min(100, cur + (e.deltaY < 0 ? 5 : -5)));
    media.muted = false;
    media.volume = next / 100;
  }, { passive: false });
  speed.onclick = (e) => {
    e.stopPropagation();
    const r = speed.getBoundingClientRect();
    showMenu(r.left, r.top - 8 - SPEEDS.length * 32 - 10, SPEEDS.map((v) => ({
      label: speedText(v), checked: media.playbackRate === v, action: () => setSpeed(media, v),
    })));
  };
  media.playbackRate = settings.playbackRate;
  paint();

  if (overlay) {
    // 마우스를 움직이면 보이고, 재생 중에 가만히 있으면 숨긴다
    let timer: number | undefined;
    const show = () => {
      bar.classList.add("show");
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (!media.paused && !bar.matches(":hover")) bar.classList.remove("show"); }, 2200);
    };
    queueMicrotask(() => {
      const host = bar.parentElement;
      host?.addEventListener("mousemove", show);
      host?.addEventListener("mouseleave", () => { if (!media.paused) bar.classList.remove("show"); });
    });
    media.addEventListener("pause", show);
    media.addEventListener("play", show);
    show();
  }
  return bar;
}

function setSpeed(media: HTMLMediaElement, v: number) {
  settings.playbackRate = v;
  saveSettings();
  media.defaultPlaybackRate = v;
  media.playbackRate = v;
  toast(`${t.speed}: ${speedText(v)}`);
}

/** 공통 재생 단축키. 처리했으면 true */
export function mediaKey(m: HTMLMediaElement, e: KeyboardEvent): boolean {
  switch (e.key) {
    case " ": case "k": m.paused ? m.play() : m.pause(); return true;
    case "j": m.currentTime = Math.max(0, m.currentTime - 10); return true;
    case "l": m.currentTime += 10; return true;
    case "m": m.muted = !m.muted; return true;
    case ">": case "]": {
      const i = SPEEDS.findIndex((v) => v > m.playbackRate);
      if (i >= 0) setSpeed(m, SPEEDS[i]);
      return true;
    }
    case "<": case "[": {
      const lower = SPEEDS.filter((v) => v < m.playbackRate);
      if (lower.length) setSpeed(m, lower[lower.length - 1]);
      return true;
    }
    case "\\": setSpeed(m, 1); return true;
  }
  return false;
}

// ───────────── MPEG-TS (.ts/.m2ts/.mts) ─────────────
// 브라우저는 MPEG-TS를 바로 못 튼다. mpegts.js(Apache-2.0)가 fMP4로 바꿔 MSE로 재생한다.
// 앱의 파일 전송은 한 번에 최대 4MB를 돌려주므로, 4MB씩 차례로 요청하는 로더를 끼운다.
const TS_EXT = new Set(["ts", "m2ts", "mts", "m2t"]);
const CHUNK = 4 * 1024 * 1024;

class ChunkLoader extends (mpegts.BaseLoader as any) {
  private aborted = false;
  static isSupported() { return true; }
  constructor(_seekHandler: unknown, _config: unknown) {
    super("aleph-chunk-loader");
    this._needStash = true;
  }
  open(ds: { url: string }, range: { from: number; to: number }) {
    this.aborted = false;
    this._status = (mpegts.LoaderStatus as any).kConnecting;
    this.run(ds.url, range).catch((err) => {
      if (this.aborted) return;
      this._status = (mpegts.LoaderStatus as any).kError;
      this._onError?.((mpegts.LoaderErrors as any).EXCEPTION, { code: -1, msg: String(err) });
    });
  }
  private async run(url: string, range: { from: number; to: number }) {
    let pos = range.from;
    let received = 0;
    let first = true;
    for (;;) {
      if (this.aborted) return;
      const to = range.to >= 0 ? Math.min(range.to, pos + CHUNK - 1) : pos + CHUNK - 1;
      const res = await fetch(url, { headers: { Range: `bytes=${pos}-${to}` } });
      if (res.status === 416) break; // 파일 끝
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number((res.headers.get("Content-Range") ?? "").split("/")[1]) || 0;
      if (first) {
        first = false;
        this._status = (mpegts.LoaderStatus as any).kBuffering;
        if (total) this._onContentLengthKnown?.((range.to >= 0 ? range.to + 1 : total) - range.from);
      }
      const buf = await res.arrayBuffer();
      if (this.aborted) return;
      if (!buf.byteLength) break;
      received += buf.byteLength;
      this._onDataArrival?.(buf, pos, received);
      pos += buf.byteLength;
      if ((total && pos >= total) || (range.to >= 0 && pos > range.to)) break;
    }
    this._status = (mpegts.LoaderStatus as any).kComplete;
    this._onComplete?.(range.from, pos - 1);
  }
  abort() {
    this.aborted = true;
    this._status = (mpegts.LoaderStatus as any).kComplete;
  }
}

function unsupported(ctx: ViewerContext, el: HTMLElement) {
  const audio = ctx.entry.kind === "audio";
  el.replaceChildren(h("div", { class: "empty-msg" },
    h("div", { class: "empty-ic", html: icon(audio ? "audio" : "video", 44, 1.4) }),
    h("div", { class: "empty-title", text: audio ? t.cantPlayAudio : t.cantPlay }),
    h("div", { class: "empty-sub", text: t.cantPlaySub }),
    h("button", { class: "btn primary", onclick: () => api.openDefault(ctx.entry.path), html: `${icon("external", 16)}<span>${t.openDefault}</span>` }),
  ));
}

export class VideoViewer implements SubViewer {
  private el: HTMLElement;
  private video: HTMLVideoElement;
  private player: mpegts.Player | null = null;
  private destroyed = false;
  private knownDuration: number | null = null;

  constructor(ctx: ViewerContext) {
    this.video = h("video", { class: "media-video", autoplay: true, preload: "metadata" });
    this.el = h("div", { class: "media-stage video" }, this.video, mediaBar(this.video, true, () => this.knownDuration));
    this.video.addEventListener("click", () => (this.video.paused ? this.video.play() : this.video.pause()));
    const fail = () => { this.player?.destroy(); this.player = null; unsupported(ctx, this.el); };
    if (TS_EXT.has(ctx.entry.ext) && mpegts.getFeatureList().msePlayback) {
      // 전체 길이를 먼저 알아내야 재생 막대로 이동할 수 있다
      api.mediaDuration(ctx.entry.path).catch(() => null).then((secs) => {
        if (this.destroyed) return;
        this.knownDuration = secs ?? null;
        this.player = mpegts.createPlayer(
          { type: "mpegts", isLive: false, url: fileUrl(ctx.entry.path), ...(secs ? { duration: secs * 1000 } : {}) },
          { customLoader: ChunkLoader as any, enableWorker: false, lazyLoad: false, autoCleanupSourceBuffer: true, accurateSeek: true },
        );
        this.player.on(mpegts.Events.ERROR, fail);
        this.player.attachMediaElement(this.video);
        this.player.load();
        (this.player.play() as Promise<void> | undefined)?.catch?.(() => {});
      });
    } else {
      this.video.src = fileUrl(ctx.entry.path);
    }
    this.video.addEventListener("error", fail);
    this.video.addEventListener("loadedmetadata", () => {
      // 소리만 있는 파일이 동영상 확장자인 경우
      if (!this.video.videoWidth && !this.video.videoHeight) this.el.classList.add("audio-only");
      ctx.changed();
    });
    ctx.stage.append(this.el);
  }

  key(e: KeyboardEvent): boolean {
    return mediaKey(this.video, e);
  }

  status() {
    const v = this.video;
    const rate = v.playbackRate !== 1 ? `${v.playbackRate}×` : "";
    return [v.videoWidth ? `${v.videoWidth} × ${v.videoHeight}` : "", rate].filter(Boolean).join("  ·  ");
  }

  destroy() {
    this.destroyed = true;
    this.player?.destroy();
    this.player = null;
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
    this.el.remove();
  }
}

export class AudioViewer implements SubViewer {
  private el: HTMLElement;
  private audio: HTMLAudioElement;
  private wave: Waveform | null = null;
  private waveHost: HTMLElement;
  private mpv: MpvMedia | null = null;
  private media!: HTMLMediaElement;
  private dead = false;
  // 헤더 없는 PCM (.wav인데 RIFF 헤더가 없음): 녹음·STT 장비에서 흔하다
  private pcmRate = 16000;
  private pcmChannels = 1;

  constructor(private ctx: ViewerContext) {
    const e = ctx.entry;
    this.audio = h("audio", { autoplay: true, preload: "metadata", crossorigin: "anonymous" });
    this.media = this.audio;
    const art = h("div", { class: "audio-art", style: { "--kc": KIND_COLOR.audio } as any, html: icon("audio", 56) });
    // 앨범 아트(셸 썸네일)가 있으면 표시
    const cover = new Image();
    cover.onload = () => { art.replaceChildren(cover); art.classList.add("has-cover"); };
    cover.src = thumbUrl(e.path, 512, e.mtime);
    this.waveHost = h("div", { class: "wave-host" });
    this.el = h("div", { class: "media-stage audio" },
      h("div", { class: "audio-card" },
        h("div", { class: "audio-head" },
          art,
          h("div", { class: "audio-meta" },
            h("div", { class: "audio-title", text: e.name.replace(/\.[^.]+$/, "") }),
            h("div", { class: "audio-sub", text: `${e.ext.toUpperCase()} · ${formatSize(e.size)}` }),
          ),
        ),
        this.waveHost,
        this.audio,
        mediaBar(this.audio, false, () => null),
      ),
    );
    // 웹 플레이어가 못 트는 오디오(WMA·APE 등)는 mpv로
    this.audio.addEventListener("error", () => this.fallbackToMpv());
    ctx.stage.append(this.el);
    this.start();
  }

  /** 재생은 바로 시작하고, 파형은 Rust가 백그라운드로 분석하며 채운다 */
  private async start() {
    const e = this.ctx.entry;
    let raw = false;
    if (e.ext === "wav" && !e.path.includes("|")) {
      // WAV는 앞 4바이트로 헤더가 있는지 본다
      const head = new Uint8Array(await api.readBytes(e.path, 0, 4).catch(() => new ArrayBuffer(0)));
      const tag = String.fromCharCode(...head);
      raw = head.length === 4 && !["RIFF", "RIFX", "RF64"].includes(tag);
    }
    if (this.dead) return;
    if (raw) {
      this.audio.src = pcmUrl(e.path, this.pcmRate, this.pcmChannels);
      this.showPcmControls();
    } else {
      this.audio.src = fileUrl(e.path);
    }
    this.wave = waveform(this.audio, e.path, raw ? { rate: this.pcmRate, channels: this.pcmChannels } : undefined);
    this.waveHost.replaceChildren(this.wave.el);
  }

  private setPcm(rate: number, channels: number) {
    this.pcmRate = rate;
    this.pcmChannels = channels;
    const t0 = this.audio.currentTime;
    // 표본율이 바뀌면 같은 '바이트 위치'가 다른 시간이 된다 → 시간 비율로 맞춘다
    const ratio = (this.audio.duration || 0) > 0 ? t0 / this.audio.duration : 0;
    this.audio.src = pcmUrl(this.ctx.entry.path, rate, channels);
    this.audio.addEventListener("loadedmetadata", () => { if (ratio) this.audio.currentTime = ratio * this.audio.duration; }, { once: true });
    this.audio.play().catch(() => {});
    this.wave?.restart({ rate, channels });
  }

  private showPcmControls() {
    const sub = this.el.querySelector(".audio-sub") as HTMLElement;
    const rate = h("select", { class: "select pcm-sel" }) as HTMLSelectElement;
    for (const r of [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000]) {
      const o = h("option", { value: String(r), text: `${(r / 1000).toLocaleString()} kHz` }) as HTMLOptionElement;
      o.selected = r === this.pcmRate;
      rate.append(o);
    }
    const chs = h("select", { class: "select pcm-sel" }) as HTMLSelectElement;
    for (const [v, l] of [[1, t.mono], [2, t.stereo]] as [number, string][]) {
      const o = h("option", { value: String(v), text: l }) as HTMLOptionElement;
      o.selected = v === this.pcmChannels;
      chs.append(o);
    }
    rate.onchange = () => this.setPcm(Number(rate.value), this.pcmChannels);
    chs.onchange = () => this.setPcm(this.pcmRate, Number(chs.value));
    sub.replaceChildren(h("span", { class: "pill", text: t.rawPcm }), rate, chs, h("span", { text: formatSize(this.ctx.entry.size) }));
    sub.classList.add("pcm");
  }

  private async fallbackToMpv() {
    if (this.dead || this.mpv) return;
    if (!(await mpvAvailable()) || this.ctx.entry.path.includes("|")) { unsupported(this.ctx, this.el); return; }
    const m = new MpvMedia();
    this.mpv = m;
    const proxy = mpvProxy(m);
    this.media = proxy;
    await m.attach(() => unsupported(this.ctx, this.el), () => {});
    try {
      await invoke("mpv_open", { path: this.ctx.entry.path, speed: settings.playbackRate, volume: 100 });
    } catch {
      unsupported(this.ctx, this.el);
      return;
    }
    // 재생 막대를 mpv에 연결하고, 파형도 mpv 재생 위치를 따라가게
    this.el.querySelector(".audio-card .media-bar")?.replaceWith(mediaBar(proxy, false, () => null));
    this.wave?.destroy();
    this.wave = waveform(proxy, this.ctx.entry.path);
    this.waveHost.replaceChildren(this.wave.el);
  }

  key(e: KeyboardEvent): boolean {
    // 파형 확대/축소
    if (this.wave && !e.ctrlKey && (e.key === "+" || e.key === "=")) { this.wave.zoom(2); return true; }
    if (this.wave && !e.ctrlKey && e.key === "-") { this.wave.zoom(1 / 2); return true; }
    if (this.wave && !e.ctrlKey && e.key === "0") { this.wave.fitAll(); return true; }
    return mediaKey(this.media, e);
  }

  destroy() {
    this.dead = true;
    if (this.mpv) { this.mpv.detach(); invoke("mpv_stop").catch(() => {}); }
    this.wave?.destroy();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.el.remove();
  }
}

// ───────────── libmpv 재생 (MediaKit과 같은 엔진) ─────────────
// 영상은 웹 화면 '뒤'의 창에 mpv가 그리고, 웹 화면은 그 영역만 투명하게 비운다.
// 재생 막대는 위의 mediaBar를 그대로 쓰도록, mpv를 <video>처럼 보이게 감싼다.


let mpvOk: Promise<boolean> | null = null;
/** libmpv를 쓸 수 있는가 (한 번만 확인) */
export function mpvAvailable(): Promise<boolean> {
  mpvOk ??= invoke<boolean>("mpv_available").catch(() => false);
  return mpvOk;
}

/** mediaBar가 쓰는 만큼만 HTMLMediaElement를 흉내 낸다 */
export class MpvMedia extends EventTarget {
  paused = false;
  duration = NaN;
  volume = 1;
  muted = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  videoWidth = 0;
  videoHeight = 0;
  private pos = 0;
  private unlisten: UnlistenFn[] = [];

  async attach(onError: (msg: string) => void, onVideo: () => void) {
    this.unlisten.push(await listen<{ name: string; value: number | boolean | null }>("mpv-prop", (ev) => {
      const { name, value } = ev.payload;
      switch (name) {
        case "time-pos": this.pos = (value as number) ?? 0; this.emit("timeupdate"); break;
        case "eof-reached": if (value) { this.paused = true; this.emit("pause"); } break;
        case "duration": this.duration = (value as number) ?? NaN; this.emit("durationchange"); break;
        case "pause": this.paused = !!value; this.emit(this.paused ? "pause" : "play"); break;
        case "volume": this.volume = ((value as number) ?? 100) / 100; this.emit("volumechange"); break;
        case "mute": this.muted = !!value; this.emit("volumechange"); break;
        case "speed": this.playbackRate = (value as number) ?? 1; this.emit("ratechange"); break;
        case "width": this.videoWidth = (value as number) ?? 0; break;
        case "height": this.videoHeight = (value as number) ?? 0; onVideo(); break;
      }
    }));
    this.unlisten.push(await listen<{ kind: string; error: string | null }>("mpv-event", (ev) => {
      if (ev.payload.kind === "error") onError(ev.payload.error ?? "");
      if (ev.payload.kind === "loaded") this.emit("loadedmetadata");
    }));
  }
  private emit(type: string) { this.dispatchEvent(new Event(type)); }

  get currentTime() { return this.pos; }
  set currentTime(v: number) { this.pos = v; invoke("mpv_command", { args: ["seek", String(v), "absolute+exact"] }).catch(() => {}); }
  play() { invoke("mpv_set", { name: "pause", value: "no" }).catch(() => {}); return Promise.resolve(); }
  pause() { invoke("mpv_set", { name: "pause", value: "yes" }).catch(() => {}); }
  set(name: string, value: string) { invoke("mpv_set", { name, value }).catch(() => {}); }
  detach() { this.unlisten.forEach((u) => u()); this.unlisten = []; }
}

/** MpvMedia에 쓰기(음량·배속 등)를 mpv로 보내는 덮개 */
export function mpvProxy(m: MpvMedia): HTMLMediaElement {
  return new Proxy(m, {
    set(target, prop, value) {
      switch (prop) {
        case "volume": target.set("volume", String(Math.round(value * 100))); break;
        case "muted": target.set("mute", value ? "yes" : "no"); break;
        case "playbackRate": target.set("speed", String(value)); break;
        case "currentTime": target.currentTime = value; return true;
      }
      (target as any)[prop] = value;
      return true;
    },
    get(target, prop) {
      const v = (target as any)[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as unknown as HTMLMediaElement;
}

export class MpvVideoViewer implements SubViewer {
  private el: HTMLElement;
  private media = new MpvMedia();
  private proxy = mpvProxy(this.media);
  private ro: ResizeObserver;
  private dead = false;

  constructor(private ctx: ViewerContext) {
    const hole = h("div", { class: "mpv-hole" });
    this.el = h("div", { class: "media-stage video mpv" }, hole, mediaBar(this.proxy, true, () => null));
    hole.addEventListener("click", () => (this.proxy.paused ? this.proxy.play() : this.proxy.pause()));
    hole.addEventListener("dblclick", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "F11", bubbles: true })));
    ctx.stage.append(this.el);
    document.documentElement.classList.add("mpv-on");
    // 영상 창을 이 영역에 정확히 맞춘다
    this.ro = new ResizeObserver(() => this.place());
    this.ro.observe(this.el);
    window.addEventListener("resize", this.place);
    this.start();
  }

  private place = () => {
    if (this.dead) return;
    const r = this.el.getBoundingClientRect();
    const d = devicePixelRatio || 1;
    invoke("mpv_bounds", { x: r.x * d, y: r.y * d, w: r.width * d, h: r.height * d, visible: r.width > 0 && r.height > 0 }).catch(() => {});
  };

  private async start() {
    await this.media.attach(
      (msg) => { if (!this.dead) { this.destroyVideo(); unsupported(this.ctx, this.el); console.warn(msg); } },
      () => this.ctx.changed(),
    );
    try {
      await invoke("mpv_open", { path: this.ctx.entry.path, speed: settings.playbackRate, volume: 100 });
      this.place();
    } catch (e) {
      if (!this.dead) { this.destroyVideo(); unsupported(this.ctx, this.el); console.warn(e); }
    }
  }

  key(e: KeyboardEvent): boolean { return mediaKey(this.proxy, e); }

  status() {
    const m = this.media;
    const rate = m.playbackRate !== 1 ? `${m.playbackRate}×` : "";
    return [m.videoWidth ? `${m.videoWidth} × ${m.videoHeight}` : "", rate].filter(Boolean).join("  ·  ");
  }

  private destroyVideo() {
    invoke("mpv_stop").catch(() => {});
    document.documentElement.classList.remove("mpv-on");
  }

  destroy() {
    this.dead = true;
    this.ro.disconnect();
    window.removeEventListener("resize", this.place);
    this.media.detach();
    this.destroyVideo();
    this.el.remove();
  }
}
