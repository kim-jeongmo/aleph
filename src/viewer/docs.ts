// 문서 뷰어: PDF, HTML, 마크다운, 텍스트/코드, 글꼴, 그 밖의 형식(정보 + 16진수 보기)

import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, fileUrl, type CodeDoc } from "../api";
import { confirmDialog, toast } from "../ui/overlay";
import { t } from "../i18n";
import { fileBadge, icon } from "../icons";
import { resolvedTheme, settings, saveSettings } from "../settings";
import { dirname, escapeHtml, formatDate, formatSize, h, resolvePath } from "../util";
import type { SubViewer, ViewerContext } from "./types";

export function toolButton(ic: string, label: string, onclick: () => void, active = false) {
  const b = h("button", { class: `tool${active ? " on" : ""}`, title: label, onclick });
  b.innerHTML = `${icon(ic, 16)}<span>${escapeHtml(label)}</span>`;
  return b;
}

/** 소스 보기 ↔ 미리 보기 전환 버튼. 소스 화면에서는 '미리 보기'로 바뀐다 */
function sourceToggle(previewIcon: string, onToggle: () => void) {
  const b = toolButton("code", t.source, onToggle);
  const set = (source: boolean) => {
    b.innerHTML = source
      ? `${icon(previewIcon, 16)}<span>${escapeHtml(t.rendered)}</span>`
      : `${icon("code", 16)}<span>${escapeHtml(t.source)}</span>`;
    b.title = source ? t.rendered : t.source;
  };
  return { el: b, set };
}

function errorBox(msg: string) {
  return h("div", { class: "empty-msg" },
    h("div", { class: "empty-ic", html: icon("file", 44, 1.4) }),
    h("div", { class: "empty-title", text: t.loadFailed }),
    h("div", { class: "empty-sub", text: msg }),
  );
}

// ───────────────────────── PDF ─────────────────────────
export class PdfViewer implements SubViewer {
  private el: HTMLElement;
  constructor(ctx: ViewerContext) {
    // WebView2에 내장된 PDF 뷰어 사용 (검색, 인쇄, 확대, 목차 지원)
    const frame = h("iframe", { class: "doc-frame", src: fileUrl(ctx.entry.path), title: ctx.entry.name });
    this.el = h("div", { class: "doc-stage" }, frame);
    ctx.stage.append(this.el);
  }
  destroy() { this.el.remove(); }
}

// ───────────────────────── 코드/텍스트 ─────────────────────────
let syntaxTheme = "";
export async function applySyntaxTheme() {
  const dark = resolvedTheme() === "dark";
  const key = dark ? "dark" : "light";
  if (syntaxTheme === key) return;
  syntaxTheme = key;
  const css = await api.syntaxCss(dark);
  let style = document.getElementById("syntax-css");
  if (!style) { style = h("style", { id: "syntax-css" }); document.head.append(style); }
  style.textContent = css;
}

function renderCode(doc: CodeDoc): HTMLElement {
  const gutter = h("pre", { class: "code-gutter", "aria-hidden": "true" });
  const lines = Math.max(1, doc.lines);
  // 줄 번호를 한 번에 문자열로 만든다 (수십만 줄도 빠르게)
  let nums = "";
  for (let i = 1; i <= lines; i++) nums += i + "\n";
  gutter.textContent = nums;
  const code = h("pre", { class: "code-body" });
  if (doc.html != null) code.innerHTML = doc.html;
  else code.textContent = doc.text ?? "";
  return h("div", { class: `code-view${settings.wrap ? " wrap" : ""}` }, gutter, code);
}

export class CodeViewer implements SubViewer {
  private el: HTMLElement;
  private doc: CodeDoc | null = null;
  private body: HTMLElement;
  private tools!: HTMLElement;
  private viewTools: HTMLElement[] = [];
  private area: HTMLTextAreaElement | null = null;
  private eol = "\n";
  private encoding = "UTF-8";
  private isDirty = false;
  /** 편집을 끝냈을 때 (마크다운/HTML은 미리 보기로 돌아가기) */
  onEndEdit: (() => void) | null = null;

  get editing() { return !!this.area; }
  get dirty() { return this.isDirty; }

  constructor(private ctx: ViewerContext) {
    this.body = h("div", { class: "doc-scroll", tabindex: "0" });
    const wrapBtn = toolButton("wrap", t.wrap, () => {
      settings.wrap = !settings.wrap;
      saveSettings();
      wrapBtn.classList.toggle("on", settings.wrap);
      this.body.querySelector(".code-view")?.classList.toggle("wrap", settings.wrap);
    }, settings.wrap);
    const editBtn = toolButton("edit", t.edit, () => this.edit());
    editBtn.title = `${t.textEdit} (E)`;
    if (ctx.entry.path.includes("|")) editBtn.hidden = true;
    this.viewTools = [editBtn, wrapBtn];
    this.tools = h("div", { class: "doc-tools" }, ...this.viewTools);
    this.el = h("div", { class: "doc-stage" }, this.tools, this.body);
    ctx.stage.append(this.el);
    this.load();
  }

  /** 감싸는 뷰어(HTML/마크다운)의 버튼을 이 화면 도구 모음 앞에 붙인다. 같은 자리에 겹쳐 가려지지 않게 */
  addTools(...els: HTMLElement[]) {
    this.viewTools = [...els, ...this.viewTools];
    if (!this.area) this.tools.replaceChildren(...this.viewTools);
  }

  // ───────── 글 편집 ─────────
  /** 편집 모드: 원래 글을 그대로(인코딩·줄바꿈 유지) 고칠 수 있게 */
  async edit() {
    if (this.area) return;
    if (this.ctx.entry.path.includes("|")) { toast(t.cantEditArchive, "error"); return; }
    let doc: CodeDoc;
    try {
      doc = await api.loadCode(this.ctx.entry.path, true);
    } catch (e) {
      toast(String(e), "error");
      return;
    }
    if (doc.truncated) { toast(t.cantEditBig, "error"); return; }
    const text = doc.text ?? "";
    this.eol = text.includes("\r\n") ? "\r\n" : "\n";
    this.encoding = doc.encoding;
    const area = h("textarea", { class: `text-editor${settings.wrap ? " wrap" : ""}`, spellcheck: "false", wrap: settings.wrap ? "soft" : "off" }) as HTMLTextAreaElement;
    area.value = text.replace(/\r\n/g, "\n");
    area.addEventListener("input", () => this.setDirty(true));
    area.addEventListener("keydown", (e) => {
      if (e.key === "F11") return;
      e.stopPropagation(); // 뷰어 단축키(화살표 등)가 글쓰기를 방해하지 않게
      if (e.ctrlKey && (e.key === "s" || e.key === "S")) { e.preventDefault(); e.shiftKey ? this.saveAs() : this.save(); }
      else if (e.key === "Tab" && !e.ctrlKey) { e.preventDefault(); document.execCommand("insertText", false, "\t"); }
      else if (e.key === "Escape") { e.preventDefault(); this.endEdit(); }
    });
    this.area = area;
    this.body.replaceChildren(area);
    this.body.classList.add("editing");
    const dirtyMark = h("span", { class: "dirty-mark", text: `● ${t.dirtyMark}` });
    const saveBtn = toolButton("save", t.save, () => this.save());
    saveBtn.title = `${t.save} (Ctrl+S)`;
    saveBtn.classList.add("primary");
    const saveAsBtn = toolButton("copy", t.saveAs, () => this.saveAs());
    saveAsBtn.title = `${t.saveAs} (Ctrl+Shift+S)`;
    const doneBtn = toolButton("check", t.endEdit, () => this.endEdit());
    doneBtn.title = `${t.endEdit} (Esc)`;
    this.tools.replaceChildren(dirtyMark, saveAsBtn, saveBtn, doneBtn);
    this.setDirty(false);
    area.focus();
    this.ctx.changed();
  }

  private setDirty(v: boolean) {
    this.isDirty = v;
    this.tools.querySelector(".dirty-mark")?.classList.toggle("show", v);
  }

  private async save(): Promise<boolean> {
    if (!this.area) return false;
    try {
      await api.saveText(this.ctx.entry.path, this.area.value.replace(/\n/g, this.eol), this.encoding);
      this.setDirty(false);
      toast(t.saved);
      return true;
    } catch (e) {
      toast(`${t.saveFailed}: ${e}`, "error");
      return false;
    }
  }

  private async saveAs() {
    if (!this.area) return;
    const e = this.ctx.entry;
    const p = await saveDialog({ defaultPath: e.path, filters: e.ext ? [{ name: e.ext.toUpperCase(), extensions: [e.ext] }] : [] }).catch(() => null);
    if (!p) return;
    try {
      await api.saveText(p, this.area.value.replace(/\n/g, this.eol), this.encoding);
      this.setDirty(false);
      toast(t.saved);
      this.ctx.openPath(p);
    } catch (err) {
      toast(`${t.saveFailed}: ${err}`, "error");
    }
  }

  async endEdit() {
    if (!this.area) return;
    if (this.isDirty && !(await confirmDialog(t.discardTitle, t.discardSub, t.discard, true))) return;
    this.area = null;
    this.isDirty = false;
    this.body.classList.remove("editing");
    this.tools.replaceChildren(...this.viewTools);
    this.body.replaceChildren();
    if (this.onEndEdit) { this.onEndEdit(); return; }
    await this.load();
  }

  private async load() {
    try {
      await applySyntaxTheme();
      this.doc = await api.loadCode(this.ctx.entry.path);
      const view = renderCode(this.doc);
      if (this.doc.truncated) this.body.append(h("div", { class: "note", text: t.truncatedNote }));
      this.body.append(view);
      this.ctx.changed();
      this.body.focus({ preventScroll: true });
    } catch (e) {
      this.body.append(errorBox(String(e)));
    }
  }

  key(e: KeyboardEvent): boolean {
    if (this.area) return false;
    // 위/아래 키는 문서 스크롤에 쓴다
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
      const s = this.body;
      const step = { ArrowUp: -48, ArrowDown: 48, PageUp: -s.clientHeight * 0.9, PageDown: s.clientHeight * 0.9, " ": s.clientHeight * 0.9 } as Record<string, number>;
      if (e.key === "Home") s.scrollTop = 0;
      else if (e.key === "End") s.scrollTop = s.scrollHeight;
      else s.scrollTop += step[e.key];
      return true;
    }
    if (e.key === "w" && !e.ctrlKey) { (this.el.querySelector(".doc-tools .tool") as HTMLElement)?.click(); return true; }
    return false;
  }

  status() {
    if (!this.doc) return "";
    return `${this.doc.lang} · ${this.doc.encoding} · ${t.lines(this.doc.lines)}`;
  }

  destroy() { this.el.remove(); }
}

// ───────────────────────── 마크다운 ─────────────────────────
export class MarkdownViewer implements SubViewer {
  private el: HTMLElement;
  private holder: HTMLElement;
  private body: HTMLElement | null = null;
  private showSource = false;
  private encoding = "";
  private code: CodeViewer | null = null;

  constructor(private ctx: ViewerContext) {
    this.holder = h("div", { class: "doc-holder" });
    this.srcBtn = sourceToggle("markdown", () => { this.showSource = !this.showSource; this.render(); });
    this.tools = h("div", { class: "doc-tools" });
    this.el = h("div", { class: "doc-stage" }, this.tools, this.holder);
    ctx.stage.append(this.el);
    this.render();
  }

  private srcBtn: { el: HTMLElement; set: (source: boolean) => void };
  private tools: HTMLElement;

  private async render() {
    this.code?.destroy();
    this.code = null;
    this.body = null;
    this.holder.replaceChildren();
    this.srcBtn.set(this.showSource);
    if (this.showSource) {
      // 소스 화면은 자기 도구 모음(편집·줄 바꿈)을 쓰므로 전환 버튼을 그쪽으로 옮긴다
      this.tools.hidden = true;
      this.code = new CodeViewer({ ...this.ctx, stage: this.holder });
      this.code.addTools(this.srcBtn.el);
      return;
    }
    this.tools.hidden = false;
    this.tools.replaceChildren(this.srcBtn.el);
    const body = h("div", { class: "doc-scroll", tabindex: "0" });
    this.body = body;
    this.holder.append(body);
    try {
      await applySyntaxTheme();
      const doc = await api.renderMarkdown(this.ctx.entry.path);
      if (this.body !== body) return;
      this.encoding = doc.encoding;
      const article = h("article", { class: "markdown-body", html: doc.html });
      this.fixLinks(article);
      if (doc.truncated) body.append(h("div", { class: "note", text: t.truncatedNote }));
      body.append(article);
      this.ctx.changed();
      body.focus({ preventScroll: true });
    } catch (e) {
      body.append(errorBox(String(e)));
    }
  }

  /** 상대 경로 이미지/링크를 로컬 파일로 연결 */
  private fixLinks(root: HTMLElement) {
    const dir = dirname(this.ctx.entry.path);
    const isAbs = (u: string) => /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//");
    root.querySelectorAll("img").forEach((img) => {
      const src = img.getAttribute("src") || "";
      if (src && !isAbs(src)) img.src = fileUrl(resolvePath(dir, decodeURI(src.split(/[?#]/)[0])));
      img.loading = "lazy";
    });
    root.querySelectorAll("a").forEach((a) => {
      const href = a.getAttribute("href") || "";
      a.addEventListener("click", (e) => {
        e.preventDefault();
        if (href.startsWith("#")) {
          const target = root.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`);
          target?.scrollIntoView({ behavior: "smooth" });
        } else if (/^https?:/i.test(href)) {
          api.openExternal(href);
        } else if (href && !isAbs(href)) {
          this.ctx.openPath(resolvePath(dir, decodeURI(href.split(/[?#]/)[0])));
        }
      });
    });
  }

  get editing() { return !!this.code?.editing; }
  get dirty() { return !!this.code?.dirty; }

  /** 편집: 원본 글(소스)을 고친다. 끝내면 다시 미리 보기로 */
  async edit() {
    if (!this.showSource) { this.showSource = true; this.render(); }
    const code = this.code as CodeViewer | null;
    if (!code) return;
    code.onEndEdit = () => { this.showSource = false; this.render(); };
    await code.edit();
  }

  key(e: KeyboardEvent): boolean {
    if (this.code) return this.code.key(e);
    if (this.body && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
      const s = this.body;
      if (e.key === "Home") s.scrollTop = 0;
      else if (e.key === "End") s.scrollTop = s.scrollHeight;
      else s.scrollTop += ({ ArrowUp: -48, ArrowDown: 48, PageUp: -s.clientHeight * 0.9, PageDown: s.clientHeight * 0.9, " ": s.clientHeight * 0.9 } as Record<string, number>)[e.key];
      return true;
    }
    return false;
  }

  status() { return this.code?.status() ?? (this.encoding ? `Markdown · ${this.encoding}` : ""); }

  destroy() { this.code?.destroy(); this.el.remove(); }
}

// ───────────────────────── HTML ─────────────────────────
let allowScriptsSession = false;

export class HtmlViewer implements SubViewer {
  private el: HTMLElement;
  private holder: HTMLElement;
  private code: CodeViewer | null = null;
  private showSource = false;

  constructor(private ctx: ViewerContext) {
    this.holder = h("div", { class: "doc-holder" });
    this.srcBtn = sourceToggle("html", () => { this.showSource = !this.showSource; this.render(); });
    const jsBtn = toolButton("shield", t.allowScripts, () => {
      allowScriptsSession = !allowScriptsSession;
      jsBtn.classList.toggle("on", allowScriptsSession);
      this.render();
    }, allowScriptsSession);
    this.jsBtn = jsBtn;
    this.tools = h("div", { class: "doc-tools" });
    this.el = h("div", { class: "doc-stage" }, this.tools, this.holder);
    ctx.stage.append(this.el);
    this.render();
  }

  private srcBtn: { el: HTMLElement; set: (source: boolean) => void };
  private jsBtn: HTMLElement;
  private tools: HTMLElement;

  private render() {
    this.code?.destroy();
    this.code = null;
    this.holder.replaceChildren();
    this.srcBtn.set(this.showSource);
    if (this.showSource) {
      // 소스 화면은 자기 도구 모음(편집·줄 바꿈)을 쓰므로 전환 버튼을 그쪽으로 옮긴다
      this.tools.hidden = true;
      this.code = new CodeViewer({ ...this.ctx, stage: this.holder });
      this.code.addTools(this.srcBtn.el);
      return;
    }
    this.tools.hidden = false;
    this.tools.replaceChildren(this.jsBtn, this.srcBtn.el);
    // 샌드박스: 앱이나 다른 로컬 파일에 접근할 수 없다. 스크립트는 사용자가 허용할 때만 실행된다.
    const frame = h("iframe", {
      class: "doc-frame white",
      sandbox: allowScriptsSession ? "allow-scripts allow-popups-to-escape-sandbox" : "",
      referrerpolicy: "no-referrer",
      src: fileUrl(this.ctx.entry.path),
      title: this.ctx.entry.name,
    });
    this.holder.append(frame);
    if (!allowScriptsSession) this.holder.append(h("div", { class: "doc-hint", text: t.scriptsBlocked }));
  }

  get editing() { return !!this.code?.editing; }
  get dirty() { return !!this.code?.dirty; }

  /** 편집: 원본 글(소스)을 고친다. 끝내면 다시 미리 보기로 */
  async edit() {
    if (!this.showSource) { this.showSource = true; this.render(); }
    const code = this.code as CodeViewer | null;
    if (!code) return;
    code.onEndEdit = () => { this.showSource = false; this.render(); };
    await code.edit();
  }

  key(e: KeyboardEvent) { return this.code?.key(e) ?? false; }
  status() { return this.code?.status() ?? "HTML"; }
  destroy() { this.code?.destroy(); this.el.remove(); }
}

// ───────────────────────── 글꼴 ─────────────────────────
let fontSeq = 0;
export class FontViewer implements SubViewer {
  private el: HTMLElement;
  private face: FontFace | null = null;

  constructor(ctx: ViewerContext) {
    this.el = h("div", { class: "doc-stage" });
    ctx.stage.append(this.el);
    const family = `aleph-font-${++fontSeq}`;
    const body = h("div", { class: "doc-scroll font-view", tabindex: "0" });
    this.el.append(body);
    const face = new FontFace(family, `url("${fileUrl(ctx.entry.path)}")`);
    face.load().then((f) => {
      this.face = f;
      document.fonts.add(f);
      const title = h("div", { class: "font-name", text: ctx.entry.name.replace(/\.[^.]+$/, ""), style: { fontFamily: family } });
      const rows = [14, 18, 24, 32, 48, 72].map((px) =>
        h("div", { class: "font-row" },
          h("span", { class: "font-px", text: `${px}px` }),
          h("div", { class: "font-sample", contentEditable: "true", spellcheck: "false", text: t.fontSample, style: { fontFamily: family, fontSize: `${px}px` } }),
        ));
      const glyphs = h("div", { class: "font-glyphs", style: { fontFamily: family },
        text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 !@#$%^&*()[]{}<>?/\\|~`'\",.:;-_=+\n가나다라마바사아자차카타파하 ㄱㄴㄷㄹㅁㅂㅅㅇ 한글 글꼴 미리보기" });
      body.append(title, glyphs, ...rows);
      ctx.changed();
    }).catch(() => body.append(errorBox("")));
  }

  destroy() {
    if (this.face) document.fonts.delete(this.face);
    this.el.remove();
  }
}

// ───────────────────────── 그 밖의 형식 ─────────────────────────
export class InfoViewer implements SubViewer {
  private el: HTMLElement;

  constructor(ctx: ViewerContext) {
    const e = ctx.entry;
    const note =
      e.kind === "archive" ? t.comingSoonArchive :
      e.kind === "office" ? t.comingSoonOffice : t.unknownType;
    const card = h("div", { class: "info-card" },
      h("div", { class: "info-badge", html: fileBadge(e.kind, e.ext) }),
      h("div", { class: "info-name", text: e.name }),
      h("div", { class: "info-meta", text: `${t.kinds[e.kind] ?? e.kind} · ${formatSize(e.size)} · ${formatDate(e.mtime)}` }),
      h("div", { class: "info-note", text: note }),
      h("div", { class: "info-actions" },
        h("button", { class: "btn primary", onclick: () => api.openDefault(e.path), html: `${icon("external", 16)}<span>${t.openDefault}</span>` }),
        h("button", { class: "btn", onclick: () => api.reveal(e.path), html: `${icon("folder", 16)}<span>${t.openInExplorer}</span>` }),
      ),
    );
    this.el = h("div", { class: "doc-stage" }, h("div", { class: "doc-scroll center" }, card));
    ctx.stage.append(this.el);
  }

  destroy() { this.el.remove(); }
}

// ───────────────────────── 오피스 · EPUB · 한글 ─────────────────────────
/** Aleph가 직접 열 수 있는 문서 확장자 */
export const OFFICE_EXT = new Set(["docx", "dotx", "docm", "xlsx", "xlsm", "xlsb", "xls", "ods", "pptx", "ppsx", "pptm", "epub", "hwpx", "hwp"]);

const WORD_EXT = new Set(["docx", "dotx", "docm"]);

export class OfficeViewer implements SubViewer {
  private el: HTMLElement;
  private scroll: HTMLElement;
  private dead = false;
  private mag = 1;
  private content: HTMLElement | null = null;

  constructor(ctx: ViewerContext) {
    this.scroll = h("div", { class: "doc-scroll", tabindex: "0" }, h("div", { class: "loading-spin" }));
    this.el = h("div", { class: "doc-stage office-stage" }, this.scroll);
    ctx.stage.append(this.el);
    // Ctrl+휠로 확대·축소
    this.scroll.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.setZoom(this.mag * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e);
    }, { passive: false });
    if (WORD_EXT.has(ctx.entry.ext)) {
      // Word는 docx-preview로 쪽 모양 그대로. 실패하면 아래의 단순 변환으로
      this.renderWord(ctx.entry.path).catch(() => { if (!this.dead) this.renderSimple(ctx); });
    } else {
      this.renderSimple(ctx);
    }
  }

  private async renderWord(path: string) {
    const [{ renderAsync }, res] = await Promise.all([import("docx-preview"), fetch(fileUrl(path))]);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.blob();
    if (this.dead) return;
    const body = h("div", { class: "word-doc" });
    const styles = h("div");
    await renderAsync(data, body, styles, {
      className: "docx",
      inWrapper: true,
      breakPages: true,
      experimental: true, // 탭 위치 계산 (목차 점선·오른쪽 쪽 번호)
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      renderComments: false,
      renderChanges: false,
      renderAltChunks: false, // 문서에 끼워 넣은 HTML은 열지 않는다
      useBase64URL: true,
    });
    if (this.dead) return;
    this.fixLinks(body);
    this.scroll.replaceChildren(styles, body);
    this.content = body;
    this.scroll.classList.add("word-scroll");
    this.scroll.focus({ preventScroll: true });
  }

  /** 문서 안 링크는 앱 안에서 열지 않고 브라우저로 */
  private fixLinks(root: HTMLElement) {
    root.querySelectorAll("a").forEach((a) => {
      const href = a.getAttribute("href") ?? "";
      if (href.startsWith("#")) return; // 문서 안 이동(목차)
      a.removeAttribute("href");
      if (/^https?:/i.test(href)) a.onclick = () => api.openExternal(href);
    });
  }

  private renderSimple(ctx: ViewerContext) {
    api.renderDocument(ctx.entry.path).then((doc) => {
      if (this.dead) return;
      this.scroll.replaceChildren();
      if (doc.note) this.scroll.append(h("div", { class: "note", text: doc.note }));
      if (doc.kind === "sheet") {
        this.showSheets(doc.sheets);
      } else {
        const page = h("article", { class: `office-page k-${doc.kind}`, html: doc.html });
        this.fixLinks(page);
        this.scroll.append(page);
        this.content = page;
      }
      this.scroll.focus({ preventScroll: true });
    }).catch((e) => {
      if (!this.dead) this.scroll.replaceChildren(errorBox(String(e)));
    });
  }

  /** 엑셀: 아래쪽 시트 탭 + 표 */
  private showSheets(sheets: { name: string; html: string }[]) {
    if (!sheets.length) { this.scroll.replaceChildren(errorBox(t.unknownType)); return; }
    const area = h("div", { class: "sheet-area" });
    const tabs = h("div", { class: "sheet-tabs" });
    const show = (i: number) => {
      area.innerHTML = sheets[i].html;
      tabs.querySelectorAll(".sheet-tab").forEach((b, k) => b.classList.toggle("on", k === i));
      this.scroll.scrollTo(0, 0);
    };
    sheets.forEach((s, i) => tabs.append(h("button", { class: "sheet-tab", text: s.name, onclick: () => show(i) })));
    this.scroll.classList.add("sheet-scroll");
    this.scroll.append(area);
    this.el.append(tabs);
    this.content = area;
    show(0);
  }

  /** 확대 배율 바꾸기. 마우스(없으면 화면 가운데) 아래 내용이 그 자리에 머물게 스크롤을 맞춘다 */
  private setZoom(z: number, at?: { clientX: number; clientY: number }) {
    if (!this.content) return;
    z = Math.max(0.25, Math.min(4, Math.round(z * 100) / 100));
    if (Math.abs(z - 1) < 0.04) z = 1;
    if (z === this.mag) return;
    const s = this.scroll;
    const r = s.getBoundingClientRect();
    const px = at ? at.clientX - r.left : s.clientWidth / 2;
    const py = at ? at.clientY - r.top : s.clientHeight / 2;
    const k = z / this.mag;
    const x = (s.scrollLeft + px) * k - px;
    const y = (s.scrollTop + py) * k - py;
    this.mag = z;
    this.content.style.zoom = z === 1 ? "" : String(z);
    s.scrollTo(x, y);
    toast(`${Math.round(z * 100)}%`);
  }

  key(e: KeyboardEvent): boolean {
    const s = this.scroll;
    if (e.ctrlKey && !e.altKey && this.content) {
      if (e.key === "=" || e.key === "+") { this.setZoom(this.mag * 1.1); return true; }
      if (e.key === "-" || e.key === "_") { this.setZoom(this.mag / 1.1); return true; }
      if (e.key === "0") { this.setZoom(1); return true; }
    }
    if (e.key === "ArrowDown") { s.scrollBy(0, 60); return true; }
    if (e.key === "ArrowUp") { s.scrollBy(0, -60); return true; }
    if (e.key === "PageDown" || e.key === " ") { s.scrollBy(0, s.clientHeight * 0.9); return true; }
    if (e.key === "PageUp") { s.scrollBy(0, -s.clientHeight * 0.9); return true; }
    return false;
  }

  destroy() { this.dead = true; this.el.remove(); }
}
