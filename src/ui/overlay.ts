// 토스트 알림, 확인 대화상자, 컨텍스트 메뉴, 모달

import { h } from "../util";
import { icon } from "../icons";
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";

/** mpv 영상이 웹 화면 앞에 있으므로, 대화상자·메뉴가 뜨는 동안 영상을 잠시 숨긴다 */
function suspendVideo(on: boolean) {
  if (document.documentElement.classList.contains("mpv-on")) invoke("mpv_suspend", { on }).catch(() => {});
}

let toastTimer: number | undefined;
export function toast(msg: string, kind: "info" | "error" = "info") {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", role: "status" });
    document.body.append(el);
  }
  el.className = `toast show ${kind}`;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove("show"), 2200);
}

/** 범용 모달. 닫힐 때 resolve */
export function modal(content: HTMLElement, opts: { wide?: boolean; className?: string } = {}): { close: () => void; done: Promise<void> } {
  const backdrop = h("div", { class: "modal-backdrop" });
  const box = h("div", { class: `modal${opts.wide ? " wide" : ""}${opts.className ? " " + opts.className : ""}`, role: "dialog", "aria-modal": "true" }, content);
  backdrop.append(box);
  document.body.append(backdrop);
  suspendVideo(true);
  requestAnimationFrame(() => backdrop.classList.add("show"));
  let resolve!: () => void;
  const done = new Promise<void>((r) => (resolve = r));
  const close = () => {
    backdrop.classList.remove("show");
    suspendVideo(false);
    document.removeEventListener("keydown", onKey, true);
    setTimeout(() => backdrop.remove(), 150);
    resolve();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  };
  document.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) close(); });
  return { close, done };
}

export function confirmDialog(title: string, sub: string, okLabel = t.ok, danger = false): Promise<boolean> {
  return new Promise((res) => {
    let result = false;
    const okBtn = h("button", { class: `btn ${danger ? "danger" : "primary"}`, text: okLabel });
    const cancelBtn = h("button", { class: "btn", text: t.cancel });
    const body = h("div", { class: "confirm" },
      h("div", { class: "confirm-title", text: title }),
      h("div", { class: "confirm-sub", text: sub }),
      h("div", { class: "modal-actions" }, cancelBtn, okBtn),
    );
    const m = modal(body);
    okBtn.onclick = () => { result = true; m.close(); };
    cancelBtn.onclick = () => m.close();
    body.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); result = true; m.close(); } });
    setTimeout(() => okBtn.focus(), 30);
    m.done.then(() => res(result));
  });
}

export interface MenuItem {
  label?: string;
  icon?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  sep?: boolean;
  action?: () => void;
}

let openMenu: HTMLElement | null = null;
export function closeMenu() {
  if (openMenu) suspendVideo(false);
  openMenu?.remove();
  openMenu = null;
}

export function showMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const menu = h("div", { class: "ctx-menu", role: "menu" });
  for (const it of items) {
    if (it.sep) { menu.append(h("div", { class: "ctx-sep" })); continue; }
    const row = h("button", { class: `ctx-item${it.danger ? " danger" : ""}`, disabled: it.disabled, role: "menuitem" });
    row.innerHTML = `<span class="ctx-ic">${it.checked ? icon("check", 16) : it.icon ? icon(it.icon, 16) : ""}</span><span class="ctx-label"></span><span class="ctx-hint"></span>`;
    row.querySelector(".ctx-label")!.textContent = it.label ?? "";
    row.querySelector(".ctx-hint")!.textContent = it.hint ?? "";
    row.onclick = () => { closeMenu(); it.action?.(); };
    menu.append(row);
  }
  document.body.append(menu);
  suspendVideo(true);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 6)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 6)}px`;
  openMenu = menu;
}

window.addEventListener("mousedown", (e) => {
  if (openMenu && !openMenu.contains(e.target as Node)) closeMenu();
}, true);
window.addEventListener("blur", closeMenu);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && openMenu) { e.stopPropagation(); closeMenu(); } }, true);
