// Fluent UI System Icons(MIT, Microsoft)에서 앱이 쓰는 아이콘만 골라 src/icon-paths.ts로 만든다.
// 사용: node scripts/gen-icons.mjs   (아이콘을 추가하면 MAP에 한 줄 넣고 다시 실행)

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "node_modules/@fluentui/svg-icons/icons");

/** 앱 안 이름 → Fluent 아이콘 이름 */
const MAP = {
  back: "arrow_left", forward: "arrow_right", up: "arrow_up", refresh: "arrow_clockwise",
  left: "chevron_left", right: "chevron_right", chevron: "chevron_right", chevronDown: "chevron_down",
  check: "checkmark", search: "search", sort: "arrow_sort", info: "info", panel: "panel_right",
  sun: "weather_sunny", moon: "weather_moon", menu: "more_horizontal", settings: "settings",
  folderOpen: "folder_open", folder: "folder", file: "document", image: "image", video: "video",
  audio: "music_note_2", pdf: "document_pdf", html: "globe", markdown: "markdown", text: "document_text",
  code: "code", font: "text_font", archive: "folder_zip", office: "document_one_page", unknown: "document",
  drive: "hard_drive", usb: "usb_stick", network: "server", cd: "record",
  desktop: "desktop", downloads: "arrow_download", documents: "document_text", pictures: "image_multiple",
  videos: "video", music: "music_note_2", home: "home",
  zoomIn: "zoom_in", zoomOut: "zoom_out", fit: "zoom_fit", actual: "ratio_one_to_one",
  rotateLeft: "arrow_rotate_counterclockwise", rotateRight: "arrow_rotate_clockwise",
  fullscreen: "full_screen_maximize", play: "play", pause: "pause", grid: "grid", filmstrip: "filmstrip",
  close: "dismiss", trash: "delete", external: "open", copy: "copy", keyboard: "keyboard", eye: "eye",
  model: "cube", rotate3d: "cube_rotate", resetView: "arrow_reset", floorGrid: "grid_dots", wireframe: "cube_tree",
  save: "save", selectAll: "select_all_on", batch: "image_multiple",
  flipH: "flip_horizontal", flipV: "flip_vertical", edit: "edit",
  rowInsert: "table_insert_row", rowDelete: "table_delete_row", colInsert: "table_insert_column", colDelete: "table_delete_column",
  speed: "top_speed", volume: "speaker_2", mute: "speaker_mute", wrap: "text_wrap", shield: "shield_checkmark", map: "location", link: "link",
  chevronUp: "chevron_up", listSmall: "list", tiles: "apps_list_detail", details: "text_bullet_list",
  minimize: "subtract", maximize: "maximize", restore: "square_multiple", apps: "apps", color: "dark_theme",
};

const pathsOf = (file) => {
  const svg = readFileSync(join(dir, file), "utf8");
  return svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
};

let out = "// 자동 생성 파일: scripts/gen-icons.mjs (Fluent UI System Icons, MIT License, © Microsoft)\n";
out += "// 20×20 viewBox. [보통, 채움]\n\n";
out += "export const ICONS: Record<string, [string, string]> = {\n";
for (const [name, fluent] of Object.entries(MAP)) {
  const reg = pathsOf(`${fluent}_20_regular.svg`);
  const fil = pathsOf(`${fluent}_20_filled.svg`);
  out += `  ${name}: [${JSON.stringify(reg)}, ${JSON.stringify(fil)}],\n`;
}
out += "};\n";
writeFileSync(join(root, "src/icon-paths.ts"), out);
console.log(`icons: ${Object.keys(MAP).length}`);
