export type SortKey = "name" | "date" | "size" | "type";
export type ViewMode = "xl" | "lg" | "md" | "sm" | "tiles" | "details";

export interface Settings {
  theme: "system" | "dark" | "light";
  thumbSize: number;
  viewMode: ViewMode;
  sort: SortKey;
  sortDesc: boolean;
  showHidden: boolean;
  wheel: "nav" | "zoom";
  infoPanel: boolean;
  sidebarWidth: number;
  lastDir: string | null;
  wrap: boolean;
  slideshowSec: number;
  filmstrip: boolean;
  /** 동영상/음악 재생 속도 */
  playbackRate: number;
  /** 화면 언어: auto(Windows 언어 따라가기) 또는 언어 코드 */
  language: string;
}

const KEY = "aleph.settings.v1";

/** 실제로 적용할 테마 (시스템 설정 따라가기 포함) */
export function resolvedTheme(): "dark" | "light" {
  if (settings.theme !== "system") return settings.theme;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const defaults: Settings = {
  theme: "system",
  thumbSize: 80,
  viewMode: "md",
  sort: "name",
  sortDesc: false,
  showHidden: false,
  wheel: "nav",
  infoPanel: false,
  sidebarWidth: 248,
  lastDir: null,
  wrap: false,
  slideshowSec: 3,
  filmstrip: true,
  playbackRate: 1,
  language: "auto",
};

function load(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...defaults };
  }
}

export const settings: Settings = load();

let timer: number | undefined;
export function saveSettings() {
  clearTimeout(timer);
  timer = window.setTimeout(() => localStorage.setItem(KEY, JSON.stringify(settings)), 200);
}
