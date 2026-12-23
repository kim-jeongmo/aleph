// 아이콘: Fluent UI System Icons(MIT, © Microsoft) — Windows 11과 같은 계열
// 새 아이콘은 scripts/gen-icons.mjs의 MAP에 추가한 뒤 `node scripts/gen-icons.mjs`

import { ICONS } from "./icon-paths";

/**
 * 아이콘 SVG 문자열.
 * @param filled true면 채움 모양 (선택된 항목 등). 숫자는 예전 호출과의 호환용으로 무시한다.
 */
export function icon(name: string, size = 20, filled: boolean | number = false): string {
  const pair = ICONS[name] ?? ICONS.file;
  const body = filled === true ? pair[1] : pair[0];
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">${body}</svg>`;
}

/** 파일 종류별 대표 색 (차분한 톤) */
export const KIND_COLOR: Record<string, string> = {
  folder: "#e8b04a", image: "#3fae8c", video: "#e0645c", audio: "#d98b3a", pdf: "#d9534f", html: "#e07b39",
  markdown: "#8a86e8", text: "#8f97a6", code: "#3b9fe0", font: "#b07fe0", archive: "#c9a227", office: "#3c7fe0", model: "#2aa79b", unknown: "#80868f",
};

const FOLDER_SVG = (c: string) =>
  `<svg class="badge folder" viewBox="0 0 96 76" aria-hidden="true">
    <path d="M4 12a8 8 0 0 1 8-8h22.7a8 8 0 0 1 5.66 2.34L46 12h38a8 8 0 0 1 8 8v44a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" fill="${c}" opacity=".78"/>
    <path d="M4 26a8 8 0 0 1 8-8h72a8 8 0 0 1 8 8v38a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" fill="${c}"/>
    <path d="M4 26a8 8 0 0 1 8-8h72a8 8 0 0 1 8 8v2H4z" fill="#fff" opacity=".18"/>
  </svg>`;

/** 썸네일이 없는 파일에 쓰는 형식 배지 */
export function fileBadge(kind: string, ext: string): string {
  const color = KIND_COLOR[kind] ?? KIND_COLOR.unknown;
  if (kind === "folder") return FOLDER_SVG(color);
  const label = (ext || kind).slice(0, 4).toUpperCase();
  return `<div class="badge file" style="--kc:${color}"><span class="badge-ic">${icon(kind, 22, true)}</span><span class="badge-ext">${label}</span></div>`;
}

/** 목록·자세히 보기용 작은 아이콘 (탐색기처럼 형식별 색) */
export function smallIcon(kind: string, _ext: string): string {
  const color = KIND_COLOR[kind] ?? KIND_COLOR.unknown;
  if (kind === "folder") {
    return `<svg class="ic" width="18" height="18" viewBox="0 0 96 76" aria-hidden="true"><path d="M4 12a8 8 0 0 1 8-8h22.7a8 8 0 0 1 5.66 2.34L46 12h38a8 8 0 0 1 8 8v44a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" fill="${color}" opacity=".78"/><path d="M4 26a8 8 0 0 1 8-8h72a8 8 0 0 1 8 8v38a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" fill="${color}"/></svg>`;
  }
  return `<span style="color:${color}">${icon(kind, 18, true)}</span>`;
}
