// CSV/TSV: 표(엑셀처럼) · 텍스트 · 편집 세 가지로 본다.
// 표: 엑셀 시트 화면(table.sheet)과 같은 모양. 칸을 골라 바로 고치고, 열 머리글을 눌러 정렬한다.
// 텍스트/글 편집: 글 화면(CodeViewer)을 그대로 쓴다 (인코딩·줄바꿈 유지).

import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { escapeHtml, h } from "../util";
import { confirmDialog, showMenu, toast } from "../ui/overlay";
import { CodeViewer, toolButton } from "./docs";
import type { SubViewer, ViewerContext } from "./types";

export const CSV_EXT = new Set(["csv", "tsv", "tab"]);

/** 표로 볼지 (파일을 넘겨도 고른 방식을 유지) */
let tableMode = true;

/** 한 번에 그리는 행 수. 스크롤이 끝에 가까워지면 더 그린다 */
const CHUNK = 500;

/** 첫 줄들에서 가장 많이 나오는 구분자 (따옴표 안은 제외) */
function detectDelimiter(text: string, ext: string): string {
  if (ext === "tsv" || ext === "tab") return "\t";
  const sample = text.slice(0, 20000);
  let best = ",", bestScore = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const counts: number[] = [];
    let inQ = false, n = 0;
    for (const ch of sample) {
      if (ch === '"') inQ = !inQ;
      else if (!inQ && ch === d) n++;
      else if (!inQ && ch === "\n") { counts.push(n); n = 0; if (counts.length >= 20) break; }
    }
    if (n) counts.push(n);
    if (!counts.length || !counts[0]) continue;
    // 줄마다 개수가 비슷할수록 좋은 구분자
    const same = counts.filter((c) => c === counts[0]).length;
    const score = counts[0] * (same / counts.length);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

/** RFC 4180: 따옴표로 감싼 칸 안의 구분자·줄바꿈·"" 처리 */
export function parseCsv(text: string, d: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [], cell = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"' && cell === "") inQ = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** 다시 CSV 글로 (꼭 필요한 칸만 따옴표로 감싼다) */
export function toCsv(rows: string[][], d: string, eol: string, trailing: boolean): string {
  const q = (v: string) => (v.includes(d) || /["\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const body = rows.map((r) => r.map(q).join(d)).join(eol);
  return trailing && rows.length ? body + eol : body;
}

/** 0 → A, 25 → Z, 26 → AA (엑셀 열 이름) */
function colName(i: number): string {
  let s = "";
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

const NUM = /^\s*[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?%?\s*$/;
const isNum = (v: string) => v.trim() !== "" && /\d/.test(v) && NUM.test(v);
const numVal = (v: string) => parseFloat(v.replace(/[,%\s]/g, ""));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export class CsvViewer implements SubViewer {
  private el: HTMLElement;
  private holder: HTMLElement;
  private tools: HTMLElement;
  private code: CodeViewer | null = null;
  private modeBtn: HTMLElement;
  private editBtn: HTMLElement;
  private info = "";
  private seq = 0;

  // ── 표 상태 ──
  private rows: string[][] = [];
  private cols = 0;
  private delim = ",";
  private eol = "\r\n";
  private trailing = true;
  private encoding = "UTF-8";
  /** 화면에 보이는 순서 (rows의 번호). 정렬하면 바뀌고, 파일에 저장되는 순서는 그대로 */
  private order: number[] = [];
  private headerRow = false;
  private sortCol = -1;
  private sortDir: 1 | -1 = 1;
  private drawn = 0;
  private body: HTMLTableSectionElement | null = null;
  private headRow: HTMLTableRowElement | null = null;
  private scroll: HTMLElement | null = null;
  /** 고른 칸: 화면 순서상 위치 p, 열 c */
  private sel: { p: number; c: number } | null = null;
  private input: HTMLInputElement | null = null;
  private tableDirty = false;
  /** 표 편집 중 (도구 모음이 저장·편집 끝내기로 바뀐다) */
  private tableEditing = false;

  constructor(private ctx: ViewerContext) {
    this.holder = h("div", { class: "doc-holder" });
    this.modeBtn = toolButton("text", t.textView, () => this.switchMode());
    this.editBtn = toolButton("edit", t.edit, () => this.edit());
    this.editBtn.title = `${t.edit} (E)`;
    if (ctx.entry.path.includes("|")) this.editBtn.hidden = true;
    this.tools = h("div", { class: "doc-tools" });
    this.el = h("div", { class: "doc-stage" }, this.tools, this.holder);
    ctx.stage.append(this.el);
    this.render();
  }

  private readonly ro = () => this.ctx.entry.path.includes("|");

  private async switchMode() {
    if (this.tableDirty && !(await confirmDialog(t.discardTitle, t.discardSub, t.discard, true))) return;
    this.tableDirty = false;
    this.tableEditing = false;
    tableMode = !tableMode;
    this.render();
  }

  /** 표 편집 시작 (편집 버튼·E, 또는 칸을 고치기 시작할 때 저절로) */
  private beginTableEdit(): boolean {
    if (this.tableEditing) return true;
    if (!this.canEditTable()) return false;
    this.tableEditing = true;
    this.renderTools();
    if (!this.sel && this.order.length) this.select(0, 0);
    return true;
  }

  /** 편집 끝내기: 저장 안 한 내용이 있으면 물어보고, 버리면 파일 내용으로 되돌린다 */
  private async endTableEdit() {
    this.commitEdit();
    if (this.tableDirty) {
      if (!(await confirmDialog(t.discardTitle, t.discardSub, t.discard, true))) return;
      this.tableDirty = false;
      this.tableEditing = false;
      this.render();
      return;
    }
    this.tableEditing = false;
    this.renderTools();
    this.scroll?.focus({ preventScroll: true });
  }

  private setModeButton() {
    const [ic, label] = tableMode ? ["text", t.textView] : ["details", t.tableView];
    this.modeBtn.innerHTML = `${icon(ic, 16)}<span>${escapeHtml(label)}</span>`;
    this.modeBtn.title = label;
  }

  private renderTools() {
    if (!this.tableEditing) { this.tools.replaceChildren(this.modeBtn, this.editBtn); return; }
    const mark = h("span", { class: `dirty-mark${this.tableDirty ? " show" : ""}`, text: `● ${t.dirtyMark}` });
    const saveBtn = toolButton("save", t.save, () => this.saveTable());
    saveBtn.title = `${t.save} (Ctrl+S)`;
    saveBtn.classList.add("primary");
    const saveAsBtn = toolButton("copy", t.saveAs, () => this.saveTableAs());
    saveAsBtn.title = `${t.saveAs} (Ctrl+Shift+S)`;
    const doneBtn = toolButton("check", t.endEdit, () => this.endTableEdit());
    doneBtn.title = `${t.endEdit} (Esc)`;
    this.tools.replaceChildren(mark, saveAsBtn, saveBtn, doneBtn);
  }

  private render() {
    const req = ++this.seq;
    this.code?.destroy();
    this.code = null;
    this.holder.replaceChildren();
    this.info = "";
    this.sel = null;
    this.input = null;
    this.body = null;
    this.setModeButton();
    if (!tableMode) {
      // 텍스트 화면은 자기 도구 모음(편집·줄 바꿈)을 쓰므로 전환 버튼을 그쪽으로 옮긴다
      this.tools.hidden = true;
      this.code = new CodeViewer({ ...this.ctx, stage: this.holder });
      this.code.addTools(this.modeBtn);
      this.ctx.changed();
      return;
    }
    this.tools.hidden = false;
    this.renderTools();
    const scroll = h("div", { class: "doc-scroll csv-scroll", tabindex: "0" }, h("div", { class: "loading-spin" }));
    this.scroll = scroll;
    this.holder.append(scroll);
    this.loadTable(scroll, req);
  }

  private async loadTable(scroll: HTMLElement, req: number) {
    let doc;
    try {
      doc = await api.loadCode(this.ctx.entry.path, true);
    } catch (e) {
      if (req === this.seq) scroll.replaceChildren(h("div", { class: "note", text: String(e) }));
      return;
    }
    if (req !== this.seq) return;
    const text = doc.text ?? "";
    this.encoding = doc.encoding;
    this.delim = detectDelimiter(text, this.ctx.entry.ext);
    this.eol = text.includes("\r\n") ? "\r\n" : "\n";
    this.trailing = /[\r\n]$/.test(text);
    this.rows = parseCsv(text, this.delim);
    while (this.rows.length && this.rows[this.rows.length - 1].every((c) => c === "")) this.rows.pop();
    this.cols = Math.max(1, this.rows.reduce((m, r) => Math.max(m, r.length), 0));
    // 첫 줄에 숫자가 하나도 없고 아래에 숫자가 있으면 머리글 줄로 보고, 정렬할 때 맨 위에 둔다
    const first = this.rows[0] ?? [];
    this.headerRow = this.rows.length > 1 && first.every((v) => !isNum(v)) &&
      this.rows.slice(1, 50).some((r) => r.some(isNum));
    this.order = this.rows.map((_, i) => i);
    this.sortCol = -1;
    // 잘린 큰 파일은 고쳐서 저장하면 뒷부분이 사라지므로 읽기 전용
    this.truncated = doc.truncated;

    scroll.replaceChildren();
    if (doc.truncated) scroll.append(h("div", { class: "note", text: t.truncatedNote }));
    const table = h("table", { class: "sheet csv-sheet" });
    const thead = document.createElement("thead");
    this.headRow = document.createElement("tr");
    thead.append(this.headRow);
    this.body = document.createElement("tbody");
    table.append(thead, this.body);
    scroll.append(h("div", { class: "sheet-area" }, table));
    this.paintHead();
    this.redraw();

    table.addEventListener("click", (e) => this.onClick(e));
    table.addEventListener("contextmenu", (e) => this.onMenu(e));
    table.addEventListener("dblclick", (e) => {
      const td = (e.target as HTMLElement).closest("td");
      if (td) this.startEdit();
    });
    scroll.addEventListener("scroll", () => {
      if (this.drawn < this.order.length && scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 800) this.more();
    }, { passive: true });

    this.updateInfo();
    scroll.focus({ preventScroll: true });
  }

  private truncated = false;

  private updateInfo() {
    this.info = `CSV · ${this.encoding} · ${t.tableSize(this.rows.length.toLocaleString(), this.cols.toLocaleString())}`;
    this.ctx.changed();
  }

  // ───────── 그리기 ─────────
  private paintHead() {
    if (!this.headRow) return;
    let html = `<th class="corner"></th>`;
    for (let c = 0; c < this.cols; c++) {
      const sorted = c === this.sortCol;
      const arrow = sorted ? (this.sortDir === 1 ? " ▲" : " ▼") : "";
      html += `<th class="col${sorted ? " sorted" : ""}" data-c="${c}" title="${escapeHtml(t.sortColumn)}">${colName(c)}${arrow}</th>`;
    }
    this.headRow.innerHTML = html;
  }

  private cellHtml(v: string, selected: boolean) {
    const cls = [isNum(v) ? "n" : "", selected ? "sel" : ""].filter(Boolean).join(" ");
    const tip = v.length > 40 ? ` title="${escapeHtml(v)}"` : "";
    return `<td${cls ? ` class="${cls}"` : ""}${tip}>${escapeHtml(v)}</td>`;
  }

  private rowHtml(p: number) {
    const r = this.order[p];
    const row = this.rows[r];
    let html = `<tr data-p="${p}"${this.headerRow && r === 0 && this.sortCol >= 0 ? ' class="hdr"' : ""}><th>${r + 1}</th>`;
    for (let c = 0; c < this.cols; c++) html += this.cellHtml(row[c] ?? "", this.sel?.p === p && this.sel.c === c);
    return html + "</tr>";
  }

  private more() {
    if (!this.body) return;
    const end = Math.min(this.order.length, this.drawn + CHUNK);
    let html = "";
    for (let p = this.drawn; p < end; p++) html += this.rowHtml(p);
    this.body.insertAdjacentHTML("beforeend", html);
    this.drawn = end;
  }

  /** keep: 지금까지 그린 만큼 다시 그리고 스크롤 위치를 지킨다 (행/열을 넣고 뺄 때) */
  private redraw(keep = false) {
    if (!this.body) return;
    const n = keep ? this.drawn : 0, top = this.scroll?.scrollTop ?? 0, left = this.scroll?.scrollLeft ?? 0;
    this.body.replaceChildren();
    this.drawn = 0;
    do this.more(); while (this.drawn < Math.min(n, this.order.length));
    if (keep && this.scroll) { this.scroll.scrollTop = top; this.scroll.scrollLeft = left; }
  }

  private td(p: number, c: number): HTMLTableCellElement | null {
    const tr = this.body?.rows[p];
    return (tr?.cells[c + 1] as HTMLTableCellElement) ?? null;
  }

  // ───────── 정렬 ─────────
  /** 열 머리글을 누를 때마다 오름차순 → 내림차순 → 원래 순서 */
  private sortBy(c: number) {
    this.commitEdit();
    if (this.sortCol !== c) { this.sortCol = c; this.sortDir = 1; }
    else if (this.sortDir === 1) this.sortDir = -1;
    else this.sortCol = -1;
    const idx = this.rows.map((_, i) => i);
    if (this.sortCol >= 0) {
      const top = this.headerRow ? [idx.shift()!] : [];
      const dir = this.sortDir;
      idx.sort((a, b) => {
        const x = this.rows[a][c] ?? "", y = this.rows[b][c] ?? "";
        if (x === "" || y === "") return x === y ? a - b : x === "" ? 1 : -1; // 빈칸은 항상 아래
        const nx = isNum(x), ny = isNum(y);
        const r = nx && ny ? numVal(x) - numVal(y) : nx !== ny ? (nx ? -1 : 1) : collator.compare(x, y);
        return r * dir || a - b;
      });
      this.order = [...top, ...idx];
    } else {
      this.order = idx;
    }
    this.sel = null;
    this.paintHead();
    this.redraw();
    if (this.scroll) this.scroll.scrollTop = 0;
  }

  // ───────── 칸 고르기 · 고치기 ─────────
  private onClick(e: MouseEvent) {
    const el = e.target as HTMLElement;
    const th = el.closest("th.col") as HTMLElement | null;
    if (th) { this.sortBy(Number(th.dataset.c)); return; }
    const td = el.closest("td") as HTMLTableCellElement | null;
    if (!td || td.querySelector("input")) return;
    const tr = td.parentElement as HTMLTableRowElement;
    this.select(Number(tr.dataset.p), td.cellIndex - 1);
  }

  private select(p: number, c: number) {
    this.commitEdit();
    p = Math.max(0, Math.min(this.order.length - 1, p));
    c = Math.max(0, Math.min(this.cols - 1, c));
    while (p >= this.drawn && this.drawn < this.order.length) this.more();
    if (this.sel) this.td(this.sel.p, this.sel.c)?.classList.remove("sel");
    this.sel = { p, c };
    const td = this.td(p, c);
    if (!td) return;
    td.classList.add("sel");
    this.reveal(td);
    this.scroll?.focus({ preventScroll: true });
  }

  /** 고른 칸이 머리글·행 번호에 가리지 않게 스크롤 */
  private reveal(td: HTMLElement) {
    const s = this.scroll;
    if (!s) return;
    const head = (this.headRow?.offsetHeight ?? 26), left = (this.body?.rows[0]?.cells[0] as HTMLElement | undefined)?.offsetWidth ?? 44;
    const top = td.offsetTop, bottom = top + td.offsetHeight;
    if (top - head < s.scrollTop) s.scrollTop = top - head;
    else if (bottom > s.scrollTop + s.clientHeight) s.scrollTop = bottom - s.clientHeight;
    const l = td.offsetLeft, r = l + td.offsetWidth;
    if (l - left < s.scrollLeft) s.scrollLeft = l - left;
    else if (r > s.scrollLeft + s.clientWidth) s.scrollLeft = r - s.clientWidth;
  }

  private canEditTable(): boolean {
    if (this.ro()) { toast(t.cantEditArchive, "error"); return false; }
    if (this.truncated) { toast(t.cantEditBig, "error"); return false; }
    return true;
  }

  /** 칸 고치기 시작. first: 입력한 첫 글자(있으면 원래 내용을 바꾼다) */
  private startEdit(first?: string) {
    if (!this.sel || this.input || !this.beginTableEdit()) return;
    const { p, c } = this.sel;
    const td = this.td(p, c);
    if (!td) return;
    const r = this.order[p];
    const old = this.rows[r][c] ?? "";
    const input = h("input", { class: "cell-input", type: "text", spellcheck: "false" }) as HTMLInputElement;
    input.value = first ?? old;
    input.style.minWidth = `${Math.max(td.offsetWidth, 80)}px`;
    td.classList.add("editing");
    td.replaceChildren(input);
    this.input = input;
    input.focus();
    if (first === undefined) input.select();
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // 뷰어 단축키(화살표·Space 등)가 입력을 방해하지 않게
      if (e.key === "Enter") { e.preventDefault(); this.commitEdit(); this.select(p + (e.shiftKey ? -1 : 1), c); }
      else if (e.key === "Tab") { e.preventDefault(); this.commitEdit(); this.select(p, c + (e.shiftKey ? -1 : 1)); }
      else if (e.key === "Escape") { e.preventDefault(); this.cancelEdit(); }
      else if (e.ctrlKey && (e.key === "s" || e.key === "S")) { e.preventDefault(); this.commitEdit(); e.shiftKey ? this.saveTableAs() : this.saveTable(); }
    });
    input.addEventListener("blur", () => this.commitEdit());
  }

  // ───────── 행 · 열 넣기/빼기 ─────────
  /** 오른쪽 클릭: 칸·행 번호·열 머리글 어디서든 그 자리를 고르고 메뉴를 연다 */
  private onMenu(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation(); // 뷰어의 파일 메뉴 대신
    const el = e.target as HTMLElement;
    const cell = el.closest("td, th") as HTMLTableCellElement | null;
    if (!cell || cell.classList.contains("corner")) return;
    this.commitEdit();
    const tr = cell.parentElement as HTMLTableRowElement;
    if (cell.classList.contains("col")) this.select(this.sel?.p ?? 0, Number(cell.dataset.c));
    else this.select(Number(tr.dataset.p), cell.tagName === "TH" ? (this.sel?.c ?? 0) : cell.cellIndex - 1);
    if (!this.sel) return;
    const off = this.ro() || this.truncated;
    showMenu(e.clientX, e.clientY, [
      { label: t.rowAbove, icon: "rowInsert", disabled: off, action: () => this.insertRow(0) },
      { label: t.rowBelow, icon: "rowInsert", hint: "Ctrl++", disabled: off, action: () => this.insertRow(1) },
      { label: t.rowDelete, icon: "rowDelete", hint: "Ctrl+-", disabled: off || this.rows.length <= 1, action: () => this.deleteRow() },
      { sep: true },
      { label: t.colLeft, icon: "colInsert", disabled: off, action: () => this.insertCol(0) },
      { label: t.colRight, icon: "colInsert", disabled: off, action: () => this.insertCol(1) },
      { label: t.colDelete, icon: "colDelete", disabled: off || this.cols <= 1, action: () => this.deleteCol() },
      { sep: true },
      { label: t.copyCell, icon: "copy", hint: "Ctrl+C", action: () => this.copyCell() },
    ]);
  }

  private changedShape(p: number, c: number) {
    this.markDirty();
    this.paintHead();
    this.sel = null;
    this.redraw(true);
    this.updateInfo();
    this.select(p, c);
  }

  /** after 0: 고른 행 위에, 1: 아래에 빈 행 */
  private insertRow(after: 0 | 1) {
    if (!this.sel || !this.beginTableEdit()) return;
    const { p, c } = this.sel;
    const r = this.order[p] + after;
    this.rows.splice(r, 0, new Array(this.cols).fill(""));
    if (r === 0) this.headerRow = false;
    this.order = this.order.map((i) => (i >= r ? i + 1 : i));
    this.order.splice(p + after, 0, r);
    this.changedShape(p + after, c);
  }

  private deleteRow() {
    if (!this.sel || this.rows.length <= 1 || !this.beginTableEdit()) return;
    const { p, c } = this.sel;
    const r = this.order[p];
    this.rows.splice(r, 1);
    if (r === 0) this.headerRow = false;
    this.order.splice(p, 1);
    this.order = this.order.map((i) => (i > r ? i - 1 : i));
    this.changedShape(Math.min(p, this.order.length - 1), c);
  }

  /** after 0: 고른 열 왼쪽에, 1: 오른쪽에 빈 열 */
  private insertCol(after: 0 | 1) {
    if (!this.sel || !this.beginTableEdit()) return;
    const { p, c } = this.sel;
    const at = c + after;
    for (const row of this.rows) {
      while (row.length < at) row.push("");
      row.splice(at, 0, "");
    }
    this.cols++;
    if (this.sortCol >= at) this.sortCol++;
    this.changedShape(p, at);
  }

  private deleteCol() {
    if (!this.sel || this.cols <= 1 || !this.beginTableEdit()) return;
    const { p, c } = this.sel;
    for (const row of this.rows) if (row.length > c) row.splice(c, 1);
    this.cols--;
    if (this.sortCol === c) this.sortCol = -1; // 보이는 순서는 그대로 두고 표시만 지운다
    else if (this.sortCol > c) this.sortCol--;
    this.changedShape(p, Math.min(c, this.cols - 1));
  }

  private copyCell() {
    if (!this.sel) return;
    navigator.clipboard.writeText(this.rows[this.order[this.sel.p]][this.sel.c] ?? "").then(() => toast(t.copied));
  }

  private setCell(p: number, c: number, v: string) {
    const r = this.order[p];
    const row = this.rows[r];
    if ((row[c] ?? "") === v) return false;
    while (row.length <= c) row.push("");
    row[c] = v;
    const td = this.td(p, c);
    if (td) td.outerHTML = this.cellHtml(v, this.sel?.p === p && this.sel.c === c);
    this.markDirty();
    return true;
  }

  private markDirty() {
    if (this.tableDirty) return;
    this.tableDirty = true;
    this.tools.querySelector(".dirty-mark")?.classList.add("show");
  }

  private commitEdit() {
    const input = this.input;
    if (!input || !this.sel) return;
    this.input = null;
    const { p, c } = this.sel;
    const r = this.order[p];
    if (!this.setCell(p, c, input.value)) {
      const td = this.td(p, c);
      if (td) td.outerHTML = this.cellHtml(this.rows[r][c] ?? "", true);
    }
  }

  private cancelEdit() {
    const input = this.input;
    if (!input || !this.sel) return;
    this.input = null;
    const { p, c } = this.sel;
    const td = this.td(p, c);
    if (td) td.outerHTML = this.cellHtml(this.rows[this.order[p]][c] ?? "", true);
    this.scroll?.focus({ preventScroll: true });
  }

  private csvText() {
    return toCsv(this.rows, this.delim, this.eol, this.trailing);
  }

  private async saveTable(): Promise<boolean> {
    this.commitEdit();
    if (!this.tableDirty || !this.canEditTable()) return false;
    try {
      await api.saveText(this.ctx.entry.path, this.csvText(), this.encoding);
      this.tableDirty = false;
      this.tools.querySelector(".dirty-mark")?.classList.remove("show");
      toast(t.saved);
      return true;
    } catch (e) {
      toast(`${t.saveFailed}: ${e}`, "error");
      return false;
    }
  }

  private async saveTableAs() {
    this.commitEdit();
    const e = this.ctx.entry;
    const p = await saveDialog({ defaultPath: e.path, filters: e.ext ? [{ name: e.ext.toUpperCase(), extensions: [e.ext] }] : [] }).catch(() => null);
    if (!p) return;
    try {
      await api.saveText(p, this.csvText(), this.encoding);
      this.tableDirty = false;
      this.tools.querySelector(".dirty-mark")?.classList.remove("show");
      toast(t.saved);
      this.ctx.openPath(p);
    } catch (err) {
      toast(`${t.saveFailed}: ${err}`, "error");
    }
  }

  get editing() { return !!this.code?.editing || !!this.input || (!this.code && this.tableEditing); }
  get capturing() { return !this.code && !!this.sel; }
  get dirty() { return !!this.code?.dirty || this.tableDirty; }

  /** 편집: 표로 보는 중이면 표를 고치고, 텍스트로 보는 중이면 글을 고친다 */
  async edit() {
    if (this.ro()) { toast(t.cantEditArchive, "error"); return; }
    if (tableMode) { if (this.body) this.beginTableEdit(); return; }
    const code = this.code as CodeViewer | null;
    if (!code) return;
    code.onEndEdit = () => this.render();
    await code.edit();
  }

  key(e: KeyboardEvent): boolean {
    if (this.code) return this.code.key(e);
    const s = this.scroll;
    if (!s || this.input) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === "s" || e.key === "S")) {
      if (this.tableEditing) { e.shiftKey ? this.saveTableAs() : this.saveTable(); return true; }
      return false;
    }
    if (this.tableEditing && !this.sel && e.key === "Escape") { this.endTableEdit(); return true; }
    if (this.sel) {
      const { p, c } = this.sel;
      const page = Math.max(1, Math.floor(s.clientHeight / 26) - 1);
      switch (e.key) {
        case "ArrowUp": this.select(ctrl ? 0 : p - 1, c); return true;
        case "ArrowDown": this.select(ctrl ? this.order.length - 1 : p + 1, c); return true;
        case "ArrowLeft": this.select(p, ctrl ? 0 : c - 1); return true;
        case "ArrowRight": this.select(p, ctrl ? this.cols - 1 : c + 1); return true;
        case "PageUp": this.select(p - page, c); return true;
        case "PageDown": this.select(p + page, c); return true;
        case "Home": this.select(ctrl ? 0 : p, 0); return true;
        case "End": this.select(ctrl ? this.order.length - 1 : p, ctrl ? this.cols - 1 : this.cols - 1); return true;
        case "Tab": this.select(p, c + (e.shiftKey ? -1 : 1)); return true;
        case "Enter": case "F2": this.startEdit(); return true;
        case "Delete": case "Backspace":
          if (this.beginTableEdit()) this.setCell(p, c, "");
          return true;
        case "Escape":
          this.td(p, c)?.classList.remove("sel");
          this.sel = null;
          return true;
      }
      if (ctrl && (e.key === "c" || e.key === "C")) { this.copyCell(); return true; }
      // 엑셀처럼 Ctrl++ 아래에 행 넣기, Ctrl+- 행 빼기
      if (ctrl && (e.key === "+" || e.key === "=")) { this.insertRow(1); return true; }
      if (ctrl && e.key === "-") { this.deleteRow(); return true; }
      // 글자를 치면 바로 그 칸을 새 내용으로 (엑셀처럼)
      if (!ctrl && !e.altKey && e.key.length === 1) { this.startEdit(e.key); e.preventDefault(); return true; }
      return false;
    }
    // 고른 칸이 없으면 위/아래로 스크롤 (왼쪽/오른쪽은 이전/다음 파일)
    const step: Record<string, number> = { ArrowUp: -48, ArrowDown: 48, PageUp: -s.clientHeight * 0.9, PageDown: s.clientHeight * 0.9 };
    if (e.key === "Home") { s.scrollTop = 0; return true; }
    if (e.key === "End") { s.scrollTop = s.scrollHeight; return true; }
    if (e.key in step) { s.scrollTop += step[e.key]; return true; }
    return false;
  }

  status() { return this.code?.status() ?? this.info; }
  destroy() { this.seq++; this.code?.destroy(); this.el.remove(); }
}
