// 동영상(mpv) 위에 떠 있는 투명 조작 창.
// mpv 영상은 웹 화면 앞의 별도 창에 그려지므로, 재생 막대·이전/다음 같은 조작은 이 창이 그린다.
// 이 창은 포커스를 받지 않아 키보드는 메인 창이 계속 받는다.

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { t } from "./i18n";
import { icon } from "./icons";
import { resolvedTheme } from "./settings";
import { initTooltips } from "./ui/tooltip";
import { h } from "./util";
import { MpvMedia, mediaBar, mpvProxy } from "./viewer/media";

document.documentElement.dataset.theme = resolvedTheme();
initTooltips();

const media = new MpvMedia();
const proxy = mpvProxy(media);
const root = document.getElementById("ovl")!;
const cmd = (c: string) => emit("ovl-cmd", c);

const counter = h("span", { class: "counter" });
const btn = (ic: string, title: string, c: string) =>
  h("button", { class: "vbtn", title, html: icon(ic, 18), onclick: (e: Event) => { e.stopPropagation(); cmd(c); } });
const nav = h("div", { class: "vbar ovl-nav" },
  h("div", { class: "vgroup" }, btn("grid", `${t.backToList} (Enter)`, "grid")),
  h("div", { class: "vgroup" }, btn("left", `${t.prev} (←)`, "prev"), counter, btn("right", `${t.next} (→)`, "next")),
  h("div", { class: "vgroup" }, btn("info", `${t.info} (I)`, "info"), btn("fullscreen", `${t.fullscreen} (F)`, "fullscreen")),
);
const bar = mediaBar(proxy, false, () => null);
const hit = h("div", { class: "ovl-hit" });
root.append(hit, h("div", { class: "ovl-bottom" }, nav, bar));

// 영상 클릭 = 재생/일시정지, 두 번 클릭 = 전체 화면
let clickTimer: number | undefined;
hit.addEventListener("click", () => {
  clearTimeout(clickTimer);
  clickTimer = window.setTimeout(() => (proxy.paused ? proxy.play() : proxy.pause()), 220);
});
hit.addEventListener("dblclick", () => { clearTimeout(clickTimer); cmd("fullscreen"); });
hit.addEventListener("wheel", (e) => cmd(e.deltaY > 0 ? "next" : "prev"), { passive: true });

// 마우스를 움직이면 보이고, 재생 중 가만히 있으면 숨긴다
let hideTimer: number | undefined;
const show = () => {
  root.classList.add("show");
  document.body.style.cursor = "";
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    if (!proxy.paused && !root.querySelector(".ovl-bottom:hover") && !document.querySelector(".ctx-menu")) {
      root.classList.remove("show");
      document.body.style.cursor = "none";
    }
  }, 2200);
};
document.addEventListener("mousemove", show);
media.addEventListener("pause", show);

// 이 창이 열리기 전에 지나간 상태(전체 길이 등)를 다시 받아 온다
media.attach(() => {}, () => {}).then(() => invoke("mpv_refresh").catch(() => {}));
listen<{ counter: string }>("ovl-state", (e) => { counter.textContent = e.payload.counter; });
emit("ovl-ready");
show();
