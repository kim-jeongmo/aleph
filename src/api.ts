// Rust 백엔드 호출과 aleph:// URL 생성

import { invoke } from "@tauri-apps/api/core";

export type Kind =
  | "folder" | "image" | "video" | "audio" | "pdf" | "html" | "markdown"
  | "text" | "code" | "font" | "archive" | "office" | "model" | "unknown";

export interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number;
  kind: Kind;
  ext: string;
}

export interface Place {
  name: string;
  path: string;
  icon: "place" | "drive" | "usb" | "network" | "cd";
  is_drive: boolean;
  total: number | null;
  free: number | null;
}

export interface AssocGroup {
  id: string; sample: string[]; count: number; recommended: boolean; enabled: boolean; default_count: number;
}
export interface AssocStatus { groups: AssocGroup[]; context_menu: boolean; path_ok: boolean; configured: boolean; modern_menu: string }

export interface DirNode { name: string; path: string }

export interface FileInfo {
  name: string; path: string; dir: string; ext: string; is_dir: boolean;
  size: number; mtime: number; ctime: number; kind: Kind;
  width: number | null; height: number | null; readonly: boolean;
}

export interface CodeDoc {
  html: string | null; text: string | null; lang: string; encoding: string;
  truncated: boolean; size: number; lines: number;
}

export interface OfficeDoc { kind: string; html: string; sheets: { name: string; html: string }[]; note: string | null }
export interface EditOptions { rotate: number; flip_h: boolean; flip_v: boolean; width: number | null; height: number | null; max_edge: number | null; scale: number | null; unique: boolean; format: string; quality: number }
export interface MarkdownDoc { html: string; encoding: string; truncated: boolean }
export interface ExifData { fields: { tag: string; value: string }[]; gps: [number, number] | null }

const IS_WINDOWS = navigator.userAgent.includes("Windows");
const BASE = IS_WINDOWS ? "http://aleph.localhost/" : "aleph://localhost/";

function encPath(p: string): string {
  let s = p.replace(/\\/g, "/");
  if (!IS_WINDOWS && s.startsWith("/")) s = s.slice(1);
  return s.split("/").map(encodeURIComponent).join("/");
}

/** 원본 파일 URL (Range 지원) */
export const fileUrl = (p: string) => BASE + "f/" + encPath(p);
/** Rust/시스템 코덱으로 디코딩한 이미지 URL */
export const decodedUrl = (p: string, mtime = 0) => `${BASE}img/${encPath(p)}?m=${Math.round(mtime)}`;
/** 썸네일 URL */
export const thumbUrl = (p: string, size: number, mtime = 0) =>
  `${BASE}thumb/${encPath(p)}?s=${size}&m=${Math.round(mtime)}`;
/** 헤더 없는 16비트 PCM을 WAV로 흘려보내는 URL (Rust가 헤더를 붙인다, 바로 재생·이동 가능) */
export const pcmUrl = (p: string, rate: number, channels: number) =>
  `${BASE}pcm/${encPath(p)}?rate=${rate}&ch=${channels}`;

/** WebView가 직접 그릴 수 있는 이미지 */
const WEB_IMAGE = new Set(["jpg", "jpeg", "jpe", "jfif", "pjpeg", "pjp", "png", "apng", "gif", "webp", "bmp", "dib", "ico", "cur", "svg", "avif"]);
export const isWebImage = (ext: string) => WEB_IMAGE.has(ext);
export const imageSrc = (e: { path: string; ext: string; mtime: number }) =>
  isWebImage(e.ext) ? fileUrl(e.path) : decodedUrl(e.path, e.mtime);

export const api = {
  takeLaunchPath: () => invoke<string | null>("take_launch_path"),
  listDir: (path: string, showHidden: boolean) => invoke<Entry[]>("list_dir", { path, showHidden }),
  listSubdirs: (path: string, showHidden: boolean) => invoke<DirNode[]>("list_subdirs", { path, showHidden }),
  listPlaces: () => invoke<Place[]>("list_places"),
  fileInfo: (path: string) => invoke<FileInfo>("file_info", { path }),
  readBytes: (path: string, offset: number, len: number) =>
    invoke<ArrayBuffer>("read_bytes", { path, offset, len }),
  reveal: (path: string) => invoke<void>("reveal_in_explorer", { path }),
  openDefault: (path: string) => invoke<void>("open_default", { path }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  trash: (path: string) => invoke<void>("move_to_trash", { path }),
  loadCode: (path: string, plain = false) => invoke<CodeDoc>("load_code", { path, plain }),
  syntaxCss: (dark: boolean) => invoke<string>("syntax_css", { dark }),
  renderMarkdown: (path: string) => invoke<MarkdownDoc>("render_markdown", { path }),
  readExif: (path: string) => invoke<ExifData>("read_exif", { path }),
  saveText: (path: string, text: string, encoding: string) => invoke<void>("save_text", { path, text, encoding }),
  renderDocument: (path: string) => invoke<OfficeDoc>("render_document", { path }),
  imageSave: (path: string, dest: string, opts: EditOptions) => invoke<string>("image_save", { path, dest, opts }),
  mediaDuration: (path: string) => invoke<number | null>("media_duration", { path }),
  windowMaterial: () => invoke<"mica" | "solid">("window_material"),
  assocStatus: () => invoke<AssocStatus>("assoc_status"),
  assocApply: (groups: string[], contextMenu: boolean) => invoke<AssocStatus>("assoc_apply", { groups, contextMenu }),
  openDefaultApps: () => invoke<void>("open_default_apps"),
};
