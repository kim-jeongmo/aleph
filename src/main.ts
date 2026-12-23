// Aleph 앱 진입점: 화면 구성, 폴더 이동, 모드 전환, 단축키

import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, type Entry } from "./api";
import { Grid, ICON_MODES, typeLabel } from "./browser/grid";
import { Sidebar } from "./browser/sidebar";
import { lang, t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { icon } from "./icons";
import { resolvedTheme, saveSettings, settings, type SortKey, type ViewMode } from "./settings";
import { openSettings } from "./ui/settings-dialog";
import { initTooltips } from "./ui/tooltip";
import { openBatchDialog } from "./ui/batch-dialog";
import { openLicenses } from "./ui/licenses-dialog";
import { InfoPanel } from "./ui/infopanel";
import { confirmDialog, modal, showMenu, toast, type MenuItem } from "./ui/overlay";
import { applySyntaxTheme } from "./viewer/docs";
import { forgetImage } from "./viewer/image";
import { Viewer } from "./viewer/viewer";
import { $, ARC, basename, collator, dirname, formatDate, formatSize, h, isBrowsableArchive, isTypingTarget, isVirtual, pathSegments } from "./util";

const VERSION = "0.1.0";
const win = getCurrentWindow();

// ───────────── 상태 ─────────────
const state = {
  dir: null as string | null,
  all: [] as Entry[],
  view: [] as Entry[],
  history: [] as string[],
  hpos: -1,
  mode: "browse" as "browse" | "view",
  filter: "",
  fullscreen: false,
};

const appEl = $("#app");
const grid = new Grid($("#grid"), {
  open: (e) => openEntry(e),
  select: (e) => { info.show(e); updateStatus(); },
  context: (e, _i, x, y) => entryMenu(e, x, y),
});
const sidebar = new Sidebar($("#sidebar"), { navigate: (p) => { exitViewer(); navigate(p); } });
const info = new InfoPanel($("#infopanel"));
const viewer = new Viewer($("#viewer"), {
  close: () => exitViewer(),
  changed: () => updateStatus(),
  indexChanged: (e) => {
    sendOverlayState();
    info.show(e);
    setTitle(e.name);
    renderCrumbs();
    const gi = state.view.findIndex((v) => v.path === e.path);
    if (gi >= 0) grid.select(gi, true);
  },
  openPath: (p) => openPath(p),
  toggleInfo: () => toggleInfo(),
  toggleFullscreen: () => toggleFullscreen(),
  context: (e, x, y) => entryMenu(e, x, y),
  saved: (p) => afterSave(p),
});

// ───────────── 정렬/필터 ─────────────
function sortEntries(list: Entry[]): Entry[] {
  const dir = settings.sortDesc ? -1 : 1;
  const by: Record<SortKey, (a: Entry, b: Entry) => number> = {
    name: (a, b) => collator.compare(a.name, b.name),
    date: (a, b) => a.mtime - b.mtime || collator.compare(a.name, b.name),
    size: (a, b) => a.size - b.size || collator.compare(a.name, b.name),
    type: (a, b) => collator.compare(a.ext, b.ext) || collator.compare(a.name, b.name),
  };
  const cmp = by[settings.sort];
  return [...list].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.is_dir && settings.sort !== "name" && settings.sort !== "date" ? collator.compare(a.name, b.name) * dir : cmp(a, b) * dir;
  });
}

function applyView(selectPath?: string | null) {
  const q = state.filter.trim().toLocaleLowerCase();
  const filtered = q ? state.all.filter((e) => e.name.toLocaleLowerCase().includes(q)) : state.all;
  state.view = sortEntries(filtered);
  const keep = selectPath ?? grid.current?.path ?? null;
  grid.setItems(state.view, keep);
  const empty = $("#grid-empty");
  empty.hidden = state.view.length > 0 || !state.dir;
  if (!empty.hidden) {
    empty.innerHTML = `<div class="empty-ic">${icon(q ? "search" : "folderOpen", 44, 1.4)}</div><div class="empty-title"></div>`;
    empty.querySelector(".empty-title")!.textContent = q ? t.noMatch : t.emptyFolder;
  }
  if (state.mode === "view") viewer.setFiles(files());
  updateStatus();
}

const files = () => state.view.filter((e) => !e.is_dir);

// ───────────── 이동 ─────────────
async function navigate(dir: string, opts: { push?: boolean; select?: string | null } = {}): Promise<boolean> {
  let entries: Entry[];
  try {
    entries = await api.listDir(dir, settings.showHidden);
  } catch (e) {
    toast(`${t.accessDenied}: ${e}`, "error");
    return false;
  }
  const changed = state.dir !== dir;
  state.dir = dir;
  state.all = entries;
  if (changed && state.filter) { state.filter = ""; ($("#filter") as HTMLInputElement).value = ""; }
  applyView(opts.select ?? (changed ? null : undefined));
  if (opts.push !== false && changed) {
    state.history = state.history.slice(0, state.hpos + 1);
    state.history.push(dir);
    state.hpos = state.history.length - 1;
  }
  settings.lastDir = dir;
  saveSettings();
  renderCrumbs();
  updateNavButtons();
  if (state.mode === "browse") setTitle(basename(dir) || dir);
  $("#welcome")?.remove();
  sidebar.reveal(isVirtual(dir) ? dirname(dir.slice(0, dir.indexOf(ARC))) : dir);
  return true;
}

async function refresh() {
  if (state.dir) await navigate(state.dir, { push: false, select: grid.current?.path });
}

function goUp() {
  if (!state.dir) return;
  const parent = dirname(state.dir);
  // 압축 맨 위에서 올라가면 압축 파일 자체를 선택
  if (parent && parent !== state.dir) navigate(parent, { select: state.dir.replace(/\|$/, "") });
}

function goHistory(delta: number) {
  // 파일을 보고 있을 때 '뒤로'는 그 파일이 있던 폴더 목록으로 돌아가는 것
  if (delta < 0 && state.mode === "view") { exitViewer(); return; }
  const i = state.hpos + delta;
  if (i < 0 || i >= state.history.length) return;
  state.hpos = i;
  exitViewer();
  navigate(state.history[i], { push: false });
}

function openEntry(e: Entry) {
  if (e.is_dir) navigate(e.path);
  else if (e.kind === "archive" && isBrowsableArchive(e.name, e.ext)) openArchive(e.path, e.ext);
  else enterViewer(e);
}

/** 압축 파일을 폴더처럼 연다. 만화책(CBZ/CB7)은 첫 그림부터 바로 보여준다 */
async function openArchive(path: string, ext: string) {
  if (!(await navigate(path + ARC))) return;
  if (ext === "cbz" || ext === "cb7") {
    let first = state.view.find((v) => v.kind === "image");
    // 그림이 폴더 하나 안에 들어 있는 흔한 구조
    if (!first && state.view.length === 1 && state.view[0].is_dir) {
      if (!(await navigate(state.view[0].path))) return;
      first = state.view.find((v) => v.kind === "image");
    }
    if (first) enterViewer(first);
  }
}

/** 어떤 경로든 연다: 폴더면 목록, 파일이면 뷰어 */
async function openPath(p: string) {
  let fi;
  try {
    fi = await api.fileInfo(p);
  } catch (e) {
    toast(`${t.loadFailed}: ${e}`, "error");
    return;
  }
  if (fi.is_dir) {
    exitViewer();
    await navigate(fi.path);
    return;
  }
  if (fi.kind === "archive" && isBrowsableArchive(fi.name, fi.ext)) {
    exitViewer();
    await openArchive(fi.path, fi.ext);
    return;
  }
  if (state.dir !== fi.dir || !state.view.some((v) => v.path === fi.path)) {
    if (state.filter) { state.filter = ""; ($("#filter") as HTMLInputElement).value = ""; }
    await navigate(fi.dir, { select: fi.path });
  }
  let entry = state.view.find((v) => v.path.toLowerCase() === fi.path.toLowerCase());
  if (!entry) {
    // 숨김 파일 등 목록에 없는 파일도 단독으로 열 수 있게
    entry = { name: fi.name, path: fi.path, is_dir: false, size: fi.size, mtime: fi.mtime, kind: fi.kind, ext: fi.ext };
    state.mode = "view";
    setModeClass();
    viewer.open([entry], 0);
    return;
  }
  if (entry.kind === "unknown" && fi.kind === "text") entry.kind = "text";
  enterViewer(entry);
}

function setModeClass() {
  appEl.classList.toggle("mode-view", state.mode === "view");
  appEl.classList.toggle("mode-browse", state.mode === "browse");
  $("#viewer").hidden = state.mode !== "view";
  $("#browser").hidden = state.mode === "view";
  updateNavButtons();
}

function enterViewer(e: Entry) {
  const list = files();
  const i = list.findIndex((f) => f.path === e.path);
  state.mode = "view";
  setModeClass();
  viewer.open(i >= 0 ? list : [e], Math.max(0, i));
}

async function exitViewer() {
  if (state.mode !== "view") return;
  // 저장 안 한 글이 있으면 먼저 물어본다
  if (!(await viewer.canLeave())) return;
  if (state.mode !== "view") return;
  const cur = viewer.current;
  if (state.fullscreen) toggleFullscreen(false);
  viewer.close();
  state.mode = "browse";
  setModeClass();
  if (cur) {
    const gi = state.view.findIndex((v) => v.path === cur.path);
    if (gi >= 0) { grid.select(gi, true); }
  }
  grid.focus();
  setTitle(state.dir ? basename(state.dir) || state.dir : "");
  renderCrumbs();
  updateStatus();
}

/** 조작 창에 '몇 번째 / 전체'를 알려 준다 */
function sendOverlayState() {
  if (state.mode !== "view") return;
  emit("ovl-state", { counter: `${(viewer.index + 1).toLocaleString()} / ${viewer.list.length.toLocaleString()}` }).catch(() => {});
}

// ───────────── 화면 갱신 ─────────────
function setTitle(name: string) {
  const title = name ? `${name} - Aleph` : "Aleph";
  document.title = title;
  // 제목줄에는 로고·이름이 따로 있으니 지금 보는 곳만 쓴다
  $("#win-title").textContent = name;
  win.setTitle(title).catch(() => {});
}

function renderCrumbs() {
  const c = $("#crumbs");
  c.replaceChildren();
  if (!state.dir) return;
  const segs = pathSegments(state.dir);
  segs.forEach((s, i) => {
    const b = h("button", { class: "crumb", text: s.name.replace(/\\$/, ""), title: s.path });
    b.onclick = (ev) => { ev.stopPropagation(); exitViewer(); navigate(s.path); };
    c.append(b);
    if (i < segs.length - 1 || state.mode === "view") c.append(h("span", { class: "crumb-sep", html: icon("chevron", 12, 2) }));
  });
  if (state.mode === "view" && viewer.current) {
    c.append(h("span", { class: "crumb current", text: viewer.current.name }));
  }
  c.scrollLeft = c.scrollWidth;
}

function editPath() {
  const c = $("#crumbs");
  if (c.querySelector("input")) return;
  const input = h("input", { class: "path-input", value: state.dir ?? "", spellcheck: "false" }) as HTMLInputElement;
  c.replaceChildren(input);
  input.focus();
  input.select();
  const done = (go: boolean) => {
    const v = input.value.trim().replace(/^"|"$/g, "");
    input.onblur = null;
    if (go && v) openPath(v);
    renderCrumbs();
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); done(true); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
  };
  input.onblur = () => done(false);
}

function updateNavButtons() {
  // 파일을 보고 있을 때 뒤로/위로는 '폴더 목록으로 돌아가기'라 항상 누를 수 있다
  const viewing = state.mode === "view";
  ($("#btn-back") as HTMLButtonElement).disabled = !viewing && state.hpos <= 0;
  ($("#btn-fwd") as HTMLButtonElement).disabled = state.hpos >= state.history.length - 1;
  ($("#btn-up") as HTMLButtonElement).disabled = !viewing && (!state.dir || dirname(state.dir) === state.dir || !dirname(state.dir));
}

const SORT_LABEL = (): Record<SortKey, string> => ({ name: t.sortName, date: t.sortDate, size: t.sortSize, type: t.sortType });

function renderSortChip() {
  $("#btn-sort").innerHTML = `${icon("sort", 18)}<span>${t.sort}</span>${icon("chevronDown", 12)}`;
  $("#btn-sort").title = `${t.sort}: ${SORT_LABEL()[settings.sort]} (${settings.sortDesc ? t.descending : t.ascending})`;
  renderListHead();
}

// ───────────── 보기 모드 (탐색기와 같은 이름·순서) ─────────────
const VIEW_ORDER: ViewMode[] = ["xl", "lg", "md", "sm", "tiles", "details"];
const VIEW_ICON: Record<ViewMode, string> = { xl: "image", lg: "grid", md: "apps", sm: "listSmall", tiles: "tiles", details: "details" };
const PRESET: Partial<Record<ViewMode, number>> = { xl: 256, lg: 144, md: 96 };
const viewLabel = (m: ViewMode) => t.viewModes[m];

function applyViewMode() {
  const m = settings.viewMode;
  const iconMode = ICON_MODES.has(m);
  grid.setView(m, settings.thumbSize);
  $("#btn-view").innerHTML = `${icon(VIEW_ICON[m], 18)}<span>${t.view}</span>${icon("chevronDown", 12)}`;
  $("#btn-view").title = `${t.view}: ${viewLabel(m)}`;
  ($(".size-ctl") as HTMLElement).hidden = !iconMode;
  const size = $("#thumb-size") as HTMLInputElement;
  size.value = String(settings.thumbSize);
  size.style.setProperty("--p", String((settings.thumbSize - 64) / 256));
  $("#browser").classList.toggle("has-head", m === "details");
  renderListHead();
}

function setViewMode(m: ViewMode) {
  settings.viewMode = m;
  if (PRESET[m]) settings.thumbSize = PRESET[m]!;
  saveSettings();
  applyViewMode();
}

/** 아이콘 크기로 가장 가까운 아이콘 모드 이름 */
const modeForSize = (px: number): ViewMode => (px >= 200 ? "xl" : px >= 120 ? "lg" : "md");

function viewMenu() {
  const r = $("#btn-view").getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, VIEW_ORDER.map((m) => ({
    label: viewLabel(m), icon: VIEW_ICON[m], checked: settings.viewMode === m, action: () => setViewMode(m),
  })));
}

/** 자세히 보기의 열 머리글 (누르면 정렬) */
function renderListHead() {
  const head = $("#list-head");
  if (settings.viewMode !== "details") { head.replaceChildren(); return; }
  const cols: [SortKey, string, string][] = [["name", t.name, "c-name"], ["date", t.modified, "c-date"], ["type", t.kind, "c-type"], ["size", t.size, "c-size"]];
  head.replaceChildren(...cols.map(([k, label, cls]) => {
    const b = h("button", { class: `lh ${cls}${settings.sort === k ? " on" : ""}`, text: label });
    if (settings.sort === k) b.insertAdjacentHTML("beforeend", icon(settings.sortDesc ? "chevronDown" : "chevronUp", 12));
    b.onclick = () => {
      if (settings.sort === k) settings.sortDesc = !settings.sortDesc;
      else { settings.sort = k; settings.sortDesc = false; }
      saveSettings();
      renderSortChip();
      applyView();
    };
    return b;
  }));
}

function updateStatus() {
  const L = $("#st-left"), M = $("#st-mid"), R = $("#st-right");
  if (state.mode === "view") {
    const e = viewer.current;
    L.textContent = e ? `${viewer.index + 1} / ${viewer.list.length}` : "";
    M.textContent = e ? `${e.name}  ·  ${formatSize(e.size)}  ·  ${formatDate(e.mtime)}` : "";
    const z = viewer.sub?.zoom;
    R.textContent = [viewer.status(), z ? `${Math.round(z.scale * 100)}%` : ""].filter(Boolean).join("  ·  ");
  } else {
    const dirs = state.view.filter((e) => e.is_dir).length;
    L.textContent = state.dir ? t.items(state.view.length) + (dirs ? `  (${t.folderCount(dirs)})` : "") : "";
    const e = grid.current;
    const sel = grid.selection();
    if (sel.length > 1) {
      const bytes = sel.reduce((a, x) => a + (x.is_dir ? 0 : x.size), 0);
      M.textContent = `${t.selectedCount(sel.length)}  ·  ${formatSize(bytes)}`;
      R.textContent = "";
      return;
    }
    M.textContent = e ? `${e.name}  ·  ${typeLabel(e)}${e.is_dir ? "" : `  ·  ${formatSize(e.size)}`}  ·  ${formatDate(e.mtime)}` : "";
    R.textContent = "";
  }
}

// ───────────── 기능 ─────────────
function toggleInfo(force?: boolean) {
  const v = force ?? !info.visible;
  info.setVisible(v);
  settings.infoPanel = v;
  saveSettings();
  $("#btn-info").classList.toggle("on", v);
}

async function toggleFullscreen(force?: boolean) {
  const want = force ?? !state.fullscreen;
  if (want && state.mode === "browse") {
    const e = grid.current;
    if (!e || e.is_dir) return;
    enterViewer(e);
  }
  state.fullscreen = want;
  appEl.classList.toggle("fullscreen", want);
  await win.setFullscreen(want).catch(() => {});
}

function applyTheme() {
  const th = resolvedTheme();
  document.documentElement.dataset.theme = th;
  // 창 테마를 맞춰야 Mica 배경 색도 따라간다
  win.setTheme(settings.theme === "system" ? null : th).catch(() => {});
  applySyntaxTheme().catch(() => {});
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (settings.theme === "system") applyTheme(); });

const settingsHooks = {
  themeChanged: () => applyTheme(),
  hiddenChanged: () => { refresh(); sidebar.reload(); },
  filmstripChanged: () => appEl.classList.toggle("no-film", !settings.filmstrip),
};
const showSettings = (tab: "general" | "assoc" = "general") => openSettings(settingsHooks, tab);

async function copyText(s: string, msg = t.pathCopied) {
  await navigator.clipboard.writeText(s);
  toast(msg);
}

async function trashEntry(e: Entry) {
  if (isVirtual(e.path)) return;
  const ok = await confirmDialog(t.confirmTrash(e.name), t.confirmTrashSub, t.moveToTrash, true);
  if (!ok) return;
  const wasViewing = state.mode === "view" && viewer.current?.path === e.path;
  const vIndex = viewer.index;
  try {
    await api.trash(e.path);
  } catch (err) {
    toast(`${t.trashFailed}: ${err}`, "error");
    return;
  }
  forgetImage(e.path);
  const gi = state.view.findIndex((v) => v.path === e.path);
  state.all = state.all.filter((v) => v.path !== e.path);
  const q = state.filter.trim().toLocaleLowerCase();
  state.view = sortEntries(q ? state.all.filter((x) => x.name.toLocaleLowerCase().includes(q)) : state.all);
  const nextSel = state.view[Math.min(gi, state.view.length - 1)];
  grid.setItems(state.view, nextSel?.path ?? null);
  toast(t.trashed);
  if (wasViewing) {
    const list = files();
    if (!list.length) { exitViewer(); return; }
    viewer.open(list, Math.min(vIndex, list.length - 1));
  }
  updateStatus();
}

/** 편집 모드로 연다 (목록에서 '편집…'을 골랐을 때) */
function editImage(e: Entry) {
  if (state.mode !== "view" || viewer.current?.path !== e.path) enterViewer(e);
  setTimeout(() => viewer.edit(), 0);
}

/** 편집해서 저장한 파일을 목록에 반영하고 바로 보여준다 */
async function afterSave(saved: string) {
  forgetImage(saved);
  const cur = viewer.current;
  if (cur) forgetImage(cur.path);
  await navigate(dirname(saved), { push: false, select: saved });
  await openPath(saved);
}

/** 여러 개를 골랐을 때의 메뉴 */
function multiMenu(sel: Entry[], x: number, y: number) {
  const images = sel.filter((e) => e.kind === "image" && !isVirtual(e.path));
  const items: MenuItem[] = [
    { label: `${t.batchEdit} (${images.length})`, icon: "batch", disabled: !images.length, action: () => batchEdit(images) },
    { sep: true },
    { label: t.copyPath, icon: "copy", hint: "Ctrl+Shift+C", action: () => copyText(sel.map((e) => e.path).join("\r\n")) },
    { sep: true },
    { label: `${t.moveToTrash} (${sel.length})`, icon: "trash", hint: "Delete", danger: true, disabled: sel.some((e) => isVirtual(e.path)), action: () => trashMany(sel) },
  ];
  showMenu(x, y, items);
}

function batchEdit(images: Entry[]) {
  if (!images.length) return;
  openBatchDialog(images, () => refresh());
}

async function trashMany(list: Entry[]) {
  if (list.length === 1) return trashEntry(list[0]);
  const ok = await confirmDialog(t.confirmTrashMany(list.length), t.confirmTrashSub, t.moveToTrash, true);
  if (!ok) return;
  let fail = 0;
  for (const e of list) {
    try { await api.trash(e.path); forgetImage(e.path); } catch { fail++; }
  }
  toast(fail ? `${t.trashFailed} (${fail})` : t.trashed, fail ? "error" : "info");
  refresh();
}

function entryMenu(e: Entry | null, x: number, y: number) {
  const sel = state.mode === "browse" ? grid.selection() : [];
  if (e && sel.length > 1 && sel.some((s) => s.path === e.path)) { multiMenu(sel, x, y); return; }
  const items: MenuItem[] = e && isVirtual(e.path)
    ? [
        // 압축 안 항목: 열기와 복사만
        { label: t.open, icon: e.is_dir ? "folderOpen" : "eye", hint: "Enter", action: () => openEntry(e) },
        { label: t.copyName, icon: "copy", action: () => copyText(e.name, t.copied) },
        { label: t.info, icon: "info", hint: "I", action: () => toggleInfo(true) },
      ]
    : e
    ? [
        { label: t.open, icon: e.is_dir ? "folderOpen" : "eye", hint: "Enter", action: () => openEntry(e) },
        ...(e.kind === "image" ? [{ label: `${t.edit}…`, icon: "edit", hint: "E", action: () => editImage(e) }] : []),
        { label: t.openDefault, icon: "external", action: () => api.openDefault(e.path) },
        { label: t.openInExplorer, icon: "folder", action: () => api.reveal(e.path) },
        { sep: true },
        { label: t.copyPath, icon: "copy", hint: "Ctrl+Shift+C", action: () => copyText(e.path) },
        { label: t.copyName, icon: "copy", action: () => copyText(e.name, t.copied) },
        { label: t.info, icon: "info", hint: "I", action: () => toggleInfo(true) },
        { sep: true },
        { label: t.moveToTrash, icon: "trash", hint: "Delete", danger: true, action: () => trashEntry(e) },
      ]
    : [
        { label: t.refresh, icon: "refresh", hint: "F5", action: () => refresh() },
        { label: t.openFolder, icon: "folderOpen", action: () => pickFolder() },
      ];
  showMenu(x, y, items);
}

function sortMenu() {
  const r = $("#btn-sort").getBoundingClientRect();
  const set = (k: SortKey) => () => { settings.sort = k; saveSettings(); renderSortChip(); applyView(); };
  showMenu(r.left, r.bottom + 4, [
    { label: t.sortName, checked: settings.sort === "name", action: set("name") },
    { label: t.sortDate, checked: settings.sort === "date", action: set("date") },
    { label: t.sortSize, checked: settings.sort === "size", action: set("size") },
    { label: t.sortType, checked: settings.sort === "type", action: set("type") },
    { sep: true },
    { label: t.ascending, checked: !settings.sortDesc, action: () => { settings.sortDesc = false; saveSettings(); renderSortChip(); applyView(); } },
    { label: t.descending, checked: settings.sortDesc, action: () => { settings.sortDesc = true; saveSettings(); renderSortChip(); applyView(); } },
  ]);
}

function mainMenu() {
  const r = $("#btn-menu").getBoundingClientRect();
  showMenu(r.right - 240, r.bottom + 4, [
    { label: t.openFolder, icon: "folderOpen", action: () => pickFolder() },
    { label: t.openFile, icon: "file", hint: "Ctrl+O", action: () => pickFile() },
    { sep: true },
    { label: t.settings, icon: "settings", hint: "Ctrl+,", action: () => showSettings() },
    { label: t.fileAssoc, icon: "apps", action: () => showSettings("assoc") },
    { sep: true },
    { label: t.selectAll, icon: "selectAll", hint: "Ctrl+A", action: () => { grid.selectAll(); updateStatus(); } },
    { label: t.batchEdit, icon: "batch", action: () => batchEdit(grid.selection().filter((x) => x.kind === "image" && !isVirtual(x.path))) },
    { sep: true },
    { label: t.shortcuts, icon: "keyboard", hint: "F1", action: () => showShortcuts() },
    { label: t.about, icon: "info", action: () => showAbout() },
  ]);
}

async function pickFolder() {
  const p = await openDialog({ directory: true, defaultPath: state.dir ?? undefined }).catch(() => null);
  if (typeof p === "string") { exitViewer(); navigate(p); }
}

async function pickFile() {
  const p = await openDialog({ multiple: false, defaultPath: state.dir ?? undefined }).catch(() => null);
  if (typeof p === "string") openPath(p);
}

function showShortcuts() {
  const list = h("div", { class: "shortcut-list" });
  for (const [k, v] of t.shortcutList) {
    list.append(h("div", { class: "sc-row" }, h("kbd", { text: k }), h("span", { text: v })));
  }
  const m = modal(h("div", {},
    h("div", { class: "modal-title", text: t.shortcuts }),
    list,
    h("div", { class: "modal-actions" }, h("button", { class: "btn primary", text: t.close, onclick: () => m.close() })),
  ), { wide: true });
}

function showAbout() {
  const m = modal(h("div", { class: "about" },
    h("img", { class: "about-logo", src: "/logo.svg", alt: "" }),
    h("div", { class: "about-name", text: "Aleph" }),
    h("div", { class: "about-tag", text: t.appTagline }),
    h("div", { class: "about-ver", text: `${t.version} ${VERSION}` }),
    h("div", { class: "about-privacy", html: `${icon("shield", 16)}<span>${t.privacy}</span>` }),
    h("div", { class: "about-oss" },
      h("span", { text: t.ossNotice }),
      h("button", { class: "link", text: t.ossLicenses, onclick: () => { m.close(); openLicenses(); } }),
    ),
    h("div", { class: "modal-actions" }, h("button", { class: "btn primary", text: t.close, onclick: () => m.close() })),
  ));
}

// ───────────── 키보드 ─────────────
document.addEventListener("keydown", (e) => {
  if (document.querySelector(".modal-backdrop")) return;
  const typing = isTypingTarget(e.target);
  const k = e.key;
  const cur = state.mode === "view" ? viewer.current : grid.current;

  // 어디서든 동작
  if (k === "F1") { e.preventDefault(); showShortcuts(); return; }
  if (e.ctrlKey && k === ",") { e.preventDefault(); showSettings(); return; }
  if (k === "F11") { e.preventDefault(); toggleFullscreen(); return; }
  if (k === "F5") { e.preventDefault(); refresh(); return; }
  if (e.ctrlKey && (k === "o" || k === "O")) { e.preventDefault(); pickFile(); return; }
  if (e.ctrlKey && (k === "l" || k === "L")) { e.preventDefault(); editPath(); return; }
  if (e.ctrlKey && (k === "f" || k === "F")) { e.preventDefault(); exitViewer(); ($("#filter") as HTMLInputElement).focus(); return; }
  if (e.ctrlKey && e.shiftKey && (k === "c" || k === "C") && cur) { e.preventDefault(); copyText(cur.path); return; }
  if (e.altKey && k === "ArrowLeft") { e.preventDefault(); goHistory(-1); return; }
  if (e.altKey && k === "ArrowRight") { e.preventDefault(); goHistory(1); return; }
  if (e.altKey && k === "ArrowUp") { e.preventDefault(); if (state.mode === "view") exitViewer(); else goUp(); return; }

  if (typing) {
    if (k === "Escape") { (e.target as HTMLElement).blur(); grid.focus(); }
    if (k === "ArrowDown" && e.target === $("#filter")) { e.preventDefault(); grid.focus(); grid.key(e); }
    return;
  }
  // iframe(PDF/HTML) 안에 포커스가 있으면 문서 쪽에 맡긴다
  if (document.activeElement?.tagName === "IFRAME") return;

  if (state.mode === "view" && viewer.editing) { if (viewer.key(e)) e.preventDefault(); return; }
  // 표에서 칸을 고른 상태 등: 뷰어가 먼저 키를 받는다 (Delete=칸 비우기, Esc=선택 해제 …)
  if (state.mode === "view" && viewer.capturing && viewer.key(e)) { e.preventDefault(); return; }
  if (k === "Delete" && cur) {
    e.preventDefault();
    const sel = state.mode === "browse" ? grid.selection() : [];
    sel.length > 1 ? trashMany(sel) : trashEntry(cur);
    return;
  }
  if (e.ctrlKey && (k === "a" || k === "A") && state.mode === "browse") { e.preventDefault(); grid.selectAll(); updateStatus(); return; }
  if (!e.ctrlKey && !e.altKey && (k === "i" || k === "I")) { e.preventDefault(); toggleInfo(); return; }
  if (!e.ctrlKey && !e.altKey && (k === "f" || k === "F")) { e.preventDefault(); toggleFullscreen(); return; }

  if (state.mode === "view") {
    if (k === "Escape") { e.preventDefault(); state.fullscreen ? toggleFullscreen(false) : exitViewer(); return; }
    if (viewer.key(e)) { e.preventDefault(); return; }
    if (k === "Enter") { e.preventDefault(); exitViewer(); return; }
  } else {
    if (k === "Backspace") { e.preventDefault(); goUp(); return; }
    if (grid.key(e)) { e.preventDefault(); return; }
  }
});

// 마우스 뒤로/앞으로 버튼
window.addEventListener("mouseup", (e) => {
  if (e.button === 3) { e.preventDefault(); state.mode === "view" ? exitViewer() : goHistory(-1); }
  if (e.button === 4) { e.preventDefault(); goHistory(1); }
});

// ───────────── 초기화 ─────────────
function initChrome() {
  const set = (id: string, ic: string, title: string, fn: () => void) => {
    const b = $(id);
    b.innerHTML = icon(ic, 18);
    b.title = title;
    b.onclick = fn;
  };
  set("#btn-back", "back", `${t.back} (Alt+←)`, () => goHistory(-1));
  set("#btn-fwd", "forward", `${t.forward} (Alt+→)`, () => goHistory(1));
  // 파일을 보고 있을 때 '위로'는 그 파일이 있던 폴더 (탐색기와 같은 동작)
  set("#btn-up", "up", `${t.up} (Backspace)`, () => { if (state.mode === "view") exitViewer(); else goUp(); });
  set("#btn-refresh", "refresh", `${t.refresh} (F5)`, () => refresh());
  $("#btn-sort").onclick = () => sortMenu();
  $("#btn-view").onclick = () => viewMenu();
  renderSortChip();
  $("#btn-info").innerHTML = `${icon("panel", 18)}<span>${t.details}</span>`;
  $("#btn-info").title = `${t.info} (I)`;
  $("#btn-info").onclick = () => toggleInfo();
  set("#btn-menu", "menu", t.moreOptions, () => mainMenu());
  $("#search-ic").innerHTML = icon("search", 16);
  $("#drop-ic").innerHTML = icon("downloads", 40);
  if (!settings.filmstrip) appEl.classList.add("no-film");

  // 창 조작 버튼 (제목 표시줄을 앱이 직접 그린다)
  const wset = (id: string, ic: string, title: string, fn: () => void) => {
    const b = $(id);
    b.innerHTML = icon(ic, 16);
    b.title = title;
    b.onclick = fn;
  };
  wset("#win-min", "minimize", t.winMin, () => win.minimize());
  wset("#win-max", "maximize", t.winMax, () => win.toggleMaximize());
  wset("#win-close", "close", t.winClose, () => win.close());
  const syncMax = async () => {
    const max = await win.isMaximized().catch(() => false);
    appEl.classList.toggle("maximized", max);
    $("#win-max").innerHTML = icon(max ? "restore" : "maximize", 16);
    $("#win-max").title = max ? t.winRestore : t.winMax;
  };
  win.onResized(() => syncMax());
  syncMax();
  $("#drop-text").textContent = t.dropHere;

  const filter = $("#filter") as HTMLInputElement;
  filter.placeholder = `${t.filter}  (Ctrl+F)`;
  filter.addEventListener("input", () => { state.filter = filter.value; applyView(); });

  const size = $("#thumb-size") as HTMLInputElement;
  size.title = t.thumbSize;
  size.addEventListener("input", () => {
    settings.thumbSize = Number(size.value);
    settings.viewMode = modeForSize(settings.thumbSize);
    saveSettings();
    applyViewMode();
  });
  if (!VIEW_ORDER.includes(settings.viewMode)) settings.viewMode = "lg";
  settings.thumbSize = Math.max(64, Math.min(320, settings.thumbSize));
  applyViewMode();
  // Ctrl+휠: 아이콘 모드에서는 크기를, 그 밖에서는 보기 모드를 한 단계씩 (탐색기와 같음)
  grid.onZoomWheel((up) => {
    const m = settings.viewMode;
    if (ICON_MODES.has(m)) {
      const next = settings.thumbSize + (up ? 16 : -16);
      if (next < 64) { setViewMode("sm"); return; }
      settings.thumbSize = Math.min(320, next);
      settings.viewMode = modeForSize(settings.thumbSize);
      saveSettings();
      applyViewMode();
    } else {
      const order: ViewMode[] = ["details", "tiles", "sm", "md"];
      const i = order.indexOf(m);
      const n = order[Math.max(0, Math.min(order.length - 1, i + (up ? 1 : -1)))];
      if (n !== m) setViewMode(n);
    }
  });

  $("#crumbs").addEventListener("click", (e) => { if (e.target === $("#crumbs")) editPath(); });

  // 사이드바 너비 조절
  const sidebarEl = $("#sidebar");
  sidebarEl.style.width = `${settings.sidebarWidth}px`;
  $("#splitter").addEventListener("pointerdown", (e) => {
    const sp = e.currentTarget as HTMLElement;
    sp.setPointerCapture(e.pointerId);
    const startX = e.clientX, startW = sidebarEl.offsetWidth;
    const move = (ev: PointerEvent) => {
      settings.sidebarWidth = Math.max(160, Math.min(480, startW + ev.clientX - startX));
      sidebarEl.style.width = `${settings.sidebarWidth}px`;
    };
    const up = () => { sp.removeEventListener("pointermove", move); saveSettings(); };
    sp.addEventListener("pointermove", move);
    sp.addEventListener("pointerup", up, { once: true });
  });

  applyTheme();
  if (settings.infoPanel) toggleInfo(true);
  updateNavButtons();
}

function showWelcome() {
  const main = $("#browser");
  main.append(h("div", { id: "welcome", class: "empty-msg welcome" },
    h("img", { class: "welcome-logo", src: "/logo.svg", alt: "" }),
    h("div", { class: "empty-title", text: t.welcomeTitle }),
    h("div", { class: "empty-sub", text: t.welcomeBody }),
    h("button", { class: "btn primary", onclick: () => pickFolder(), html: `${icon("folderOpen", 16)}<span>${t.openFolder}</span>` }),
  ));
}

async function boot() {
  invoke("set_ui_lang", { lang }).catch(() => {});
  initTooltips();
  const material = await api.windowMaterial().catch(() => "solid");
  document.documentElement.classList.toggle("mica", material === "mica");
  initChrome();
  setModeClass();

  // 동영상 위 조작 창(overlay.html)에서 온 명령
  listen<string>("ovl-cmd", (ev) => {
    switch (ev.payload) {
      case "grid": exitViewer(); break;
      case "prev": viewer.prev(); break;
      case "next": viewer.next(); break;
      case "info": toggleInfo(); break;
      case "fullscreen": toggleFullscreen(); break;
    }
  });
  listen("ovl-ready", () => sendOverlayState());

  // 외부에서 파일 열기 요청 (이미 실행 중일 때 탐색기에서 더블클릭)
  listen<string>("open-path", (ev) => openPath(ev.payload));

  // 끌어다 놓기
  const overlay = $("#drop-overlay");
  getCurrentWebview().onDragDropEvent((ev) => {
    const p = ev.payload;
    if (p.type === "enter" || p.type === "over") overlay.classList.add("show");
    else if (p.type === "leave") overlay.classList.remove("show");
    else if (p.type === "drop") {
      overlay.classList.remove("show");
      if (p.paths.length) openPath(p.paths[0]);
    }
  });

  const sidebarReady = sidebar.init().catch(() => {});
  const launch = await api.takeLaunchPath().catch(() => null);

  let opened = false;
  if (launch) {
    await openPath(launch);
    opened = !!state.dir;
  }
  if (!opened && settings.lastDir) opened = await navigate(settings.lastDir);
  if (!opened) {
    await sidebarReady;
    const pics = (await api.listPlaces().catch(() => [])).find((p) => p.name === "pictures");
    if (pics) opened = await navigate(pics.path);
  }
  if (!opened) showWelcome();

  // 첫 화면을 그린 뒤 창을 보여준다 (흰 화면 깜빡임 방지)
  requestAnimationFrame(() => win.show().then(() => win.setFocus()).catch(() => {}));
  grid.focus();
}

boot();
