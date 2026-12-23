// 다국어: 언어 파일은 src/locales/ 에 있다. 새 언어는 Dict 구조를 그대로 따르는 파일을 추가하고 LANGS에 한 줄 넣으면 된다.

import { settings } from "./settings";
import { ko, type Dict } from "./locales/ko";
import { en } from "./locales/en";
import { ja } from "./locales/ja";
import { zhCN } from "./locales/zh-CN";
import { zhTW } from "./locales/zh-TW";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { de } from "./locales/de";
import { vi } from "./locales/vi";

export type { Dict };

/** 지원 언어: 코드, 그 언어로 쓴 이름, 사전 */
export const LANGS: { code: string; name: string; dict: Dict }[] = [
  { code: "ko", name: "한국어", dict: ko },
  { code: "en", name: "English", dict: en },
  { code: "ja", name: "日本語", dict: ja },
  { code: "zh-CN", name: "简体中文", dict: zhCN },
  { code: "zh-TW", name: "繁體中文", dict: zhTW },
  { code: "es", name: "Español", dict: es },
  { code: "fr", name: "Français", dict: fr },
  { code: "de", name: "Deutsch", dict: de },
  { code: "vi", name: "Tiếng Việt", dict: vi },
];

/** 설정(자동이면 Windows 언어)에 맞는 언어 코드 */
export function pickLang(): string {
  const want = settings.language && settings.language !== "auto" ? settings.language : navigator.language;
  const l = want.toLowerCase();
  const exact = LANGS.find((x) => x.code.toLowerCase() === l);
  if (exact) return exact.code;
  // zh-HK/zh-MO는 번체, 그 밖의 zh는 간체
  if (l.startsWith("zh")) return /hant|tw|hk|mo/.test(l) ? (LANGS.find((x) => x.code === "zh-TW")?.code ?? "en") : (LANGS.find((x) => x.code === "zh-CN")?.code ?? "en");
  const base = LANGS.find((x) => x.code.split("-")[0] === l.split("-")[0]);
  return base?.code ?? "en";
}

export const lang = pickLang();
export const t: Dict = LANGS.find((x) => x.code === lang)!.dict;
document.documentElement.lang = lang;
