export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) =>
  root.querySelector(sel) as T;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatDate(ms: number): string {
  if (!ms) return "-";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const collator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });

export function sep(p: string) { return p.includes("\\") ? "\\" : "/"; }

/** 압축 안 경로 구분자: `압축파일|안쪽/경로` */
export const ARC = "|";
export const isVirtual = (p: string) => p.includes(ARC);
const BROWSABLE = new Set(["zip", "cbz", "jar", "apk", "7z", "cb7", "tar", "tgz"]);
/** 폴더처럼 열 수 있는 압축 파일인가 */
export function isBrowsableArchive(name: string, ext: string): boolean {
  return BROWSABLE.has(ext) || name.toLowerCase().endsWith(".tar.gz");
}
/** 압축 안 경로를 (압축파일, 안쪽 경로)로 */
function splitArc(p: string): [string, string] {
  const i = p.indexOf(ARC);
  return [p.slice(0, i), p.slice(i + 1).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")];
}

export function dirname(p: string): string {
  if (isVirtual(p)) {
    const [arc, inner] = splitArc(p);
    if (!inner) return dirname(arc);
    const i = inner.lastIndexOf("/");
    return i < 0 ? arc + ARC : arc + ARC + inner.slice(0, i);
  }
  const t = p.replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("\\"), t.lastIndexOf("/"));
  if (i < 0) return "";
  const d = t.slice(0, i);
  return /^[A-Za-z]:$/.test(d) ? d + "\\" : d || "/";
}

export function basename(p: string): string {
  if (isVirtual(p)) {
    const [arc, inner] = splitArc(p);
    return inner ? inner.slice(inner.lastIndexOf("/") + 1) : basename(arc);
  }
  const t = p.replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("\\"), t.lastIndexOf("/"));
  return i < 0 ? t : t.slice(i + 1);
}

/** 문서 기준 상대 경로를 절대 경로로 */
export function resolvePath(baseDir: string, rel: string): string {
  if (isVirtual(baseDir)) {
    const [arc, inner] = splitArc(baseDir);
    const parts = inner ? inner.split("/") : [];
    for (const seg of rel.split(/[\\/]/)) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return arc + ARC + parts.join("/");
  }
  const s = sep(baseDir);
  const parts = baseDir.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const seg of rel.split(/[\\/]/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (parts.length > 1) parts.pop(); }
    else parts.push(seg);
  }
  return parts.join(s);
}

/** 경로를 이동 경로(breadcrumb)용 조각으로 */
export function pathSegments(p: string): { name: string; path: string }[] {
  if (isVirtual(p)) {
    const [arc, inner] = splitArc(p);
    const out = pathSegments(arc);
    if (out.length) out[out.length - 1].path = arc + ARC; // 압축 파일 이름을 누르면 압축 안 맨 위로
    let acc = "";
    for (const part of inner.split("/").filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part;
      out.push({ name: part, path: arc + ARC + acc });
    }
    return out;
  }
  const s = sep(p);
  const unc = p.startsWith("\\\\");
  const abs = p.startsWith("/") && !unc;
  const parts = p.split(/[\\/]/).filter(Boolean);
  const out: { name: string; path: string }[] = [];
  let acc = "";
  parts.forEach((part, i) => {
    if (i === 0) acc = /^[A-Za-z]:$/.test(part) ? part + s : unc ? "\\\\" + part : abs ? "/" + part : part;
    else acc = acc.endsWith(s) ? acc + part : acc + s + part;
    out.push({ name: part, path: acc });
  });
  return out;
}

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T {
  let t: number | undefined;
  return ((...a: any[]) => { clearTimeout(t); t = window.setTimeout(() => fn(...a), ms); }) as T;
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function isTypingTarget(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}
