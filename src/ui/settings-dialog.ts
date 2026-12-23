// 설정 창: 일반(화면·조작) / 파일 연결(더블클릭·오른쪽 클릭 메뉴)

import { api, type AssocStatus } from "../api";
import { LANGS, t } from "../i18n";
import { icon } from "../icons";
import { saveSettings, settings } from "../settings";
import { h } from "../util";
import { modal, toast } from "./overlay";

export interface SettingsHooks {
  themeChanged(): void;
  hiddenChanged(): void;
  filmstripChanged(): void;
}

type Tab = "general" | "assoc";

function segmented<T extends string>(value: T, options: [T, string][], onChange: (v: T) => void): HTMLElement {
  const box = h("div", { class: "seg", role: "radiogroup" });
  for (const [v, label] of options) {
    const b = h("button", { class: `seg-btn${v === value ? " on" : ""}`, role: "radio", "aria-checked": String(v === value), text: label });
    b.onclick = () => {
      box.querySelectorAll(".seg-btn").forEach((x) => { x.classList.remove("on"); x.setAttribute("aria-checked", "false"); });
      b.classList.add("on");
      b.setAttribute("aria-checked", "true");
      onChange(v);
    };
    box.append(b);
  }
  return box;
}

function toggle(checked: boolean, onChange: (v: boolean) => void): HTMLInputElement {
  const input = h("input", { type: "checkbox", class: "switch", role: "switch" }) as HTMLInputElement;
  input.checked = checked;
  input.onchange = () => onChange(input.checked);
  return input;
}

function row(label: string, control: HTMLElement, sub?: string): HTMLElement {
  return h("div", { class: "set-row" },
    h("div", { class: "set-text" },
      h("div", { class: "set-label", text: label }),
      sub ? h("div", { class: "set-sub", text: sub }) : null,
    ),
    control,
  );
}

function generalPane(hooks: SettingsHooks): HTMLElement {
  const interval = h("select", { class: "select" }) as HTMLSelectElement;
  for (const n of [2, 3, 5, 8, 10]) {
    const o = h("option", { value: String(n), text: t.seconds(n) }) as HTMLOptionElement;
    o.selected = settings.slideshowSec === n;
    interval.append(o);
  }
  interval.onchange = () => { settings.slideshowSec = Number(interval.value); saveSettings(); };

  const langSel = h("select", { class: "select" }) as HTMLSelectElement;
  for (const [code, name] of [["auto", t.languageAuto], ...LANGS.map((l) => [l.code, l.name])]) {
    const o = h("option", { value: code, text: name }) as HTMLOptionElement;
    o.selected = (settings.language || "auto") === code;
    langSel.append(o);
  }
  langSel.onchange = () => {
    settings.language = langSel.value;
    // 바로 저장하고 화면을 새 언어로 다시 그린다
    localStorage.setItem("aleph.settings.v1", JSON.stringify(settings));
    location.reload();
  };

  return h("div", { class: "set-pane" },
    h("div", { class: "set-group-title", text: t.appearance }),
    h("div", { class: "set-card" },
      row(`${t.language} · Language`, langSel),
      row(t.theme, segmented(settings.theme, [["system", t.themeSystem], ["light", t.themeLight], ["dark", t.themeDark]], (v) => {
        settings.theme = v; saveSettings(); hooks.themeChanged();
      })),
      row(t.filmstrip, toggle(settings.filmstrip, (v) => { settings.filmstrip = v; saveSettings(); hooks.filmstripChanged(); })),
    ),
    h("div", { class: "set-group-title", text: t.general }),
    h("div", { class: "set-card" },
      row(t.wheel, segmented(settings.wheel, [["nav", t.wheelNavShort], ["zoom", t.wheelZoomShort]], (v) => {
        settings.wheel = v; saveSettings();
      })),
      row(t.showHidden, toggle(settings.showHidden, (v) => { settings.showHidden = v; saveSettings(); hooks.hiddenChanged(); })),
      row(t.slideshowInterval, interval),
    ),
  );
}

/** Windows 11 새 메뉴 등록 상태 설명 */
function modernNote(state: string): string {
  if (state === "on") return t.modernMenuOn;
  if (state === "error:needs-signing") return t.modernMenuSigning;
  if (state.startsWith("error:")) return `${t.modernMenuError}: ${state.slice(6)}`;
  return t.ctxMenuSub;
}

function assocPane(): HTMLElement {
  const pane = h("div", { class: "set-pane" }, h("div", { class: "set-loading loading-spin" }));
  let status: AssocStatus | null = null;
  const picked = new Set<string>();
  let ctx = true;

  const render = () => {
    if (!status) return;
    const list = h("div", { class: "set-card assoc-list" });
    // 맨 위 '모두 선택': 일부만 골랐으면 중간 상태로 보인다
    const all = h("input", { type: "checkbox", class: "check" }) as HTMLInputElement;
    const boxes: [string, HTMLInputElement][] = [];
    const syncAll = () => {
      const n = boxes.filter(([, b]) => b.checked).length;
      all.checked = n === boxes.length;
      all.indeterminate = n > 0 && n < boxes.length;
    };
    all.onchange = () => {
      for (const [id, b] of boxes) { b.checked = all.checked; all.checked ? picked.add(id) : picked.delete(id); }
      syncAll();
    };
    list.append(h("label", { class: "assoc-row assoc-all" }, all, h("span", { class: "assoc-name", text: t.selectAll })));
    for (const g of status.groups) {
      const cb = h("input", { type: "checkbox", class: "check" }) as HTMLInputElement;
      cb.checked = picked.has(g.id);
      cb.onchange = () => { cb.checked ? picked.add(g.id) : picked.delete(g.id); syncAll(); };
      boxes.push([g.id, cb]);
      const more = g.count - g.sample.length;
      const exts = g.sample.map((e) => e.toUpperCase()).join(", ") + (more > 0 ? ` ${t.assocMore(more)}` : "");
      const state = g.enabled ? t.assocIsDefault(g.default_count, g.count) : "";
      list.append(h("label", { class: "assoc-row" },
        cb,
        h("span", { class: "assoc-ic", html: icon(g.id === "markdown" ? "markdown" : g.id, 20) }),
        h("span", { class: "assoc-text" },
          h("span", { class: "assoc-name" },
            h("span", { text: t.assocGroups[g.id] ?? g.id }),
            g.recommended ? h("span", { class: "tag", text: t.recommended }) : null,
          ),
          h("span", { class: "assoc-exts", text: exts }),
        ),
        state ? h("span", { class: `assoc-state${g.default_count >= g.count ? " full" : ""}`, html: `${icon("check", 16)}<span>${state}</span>` }) : null,
      ));
    }

    syncAll();
    const applyBtn = h("button", { class: "btn primary", text: t.apply }) as HTMLButtonElement;
    const removeBtn = h("button", { class: "btn subtle", text: t.removeAll }) as HTMLButtonElement;
    const run = async (groups: string[], menu: boolean, msg: string) => {
      applyBtn.disabled = removeBtn.disabled = true;
      applyBtn.textContent = t.applying;
      try {
        status = await api.assocApply(groups, menu);
        toast(msg);
        render();
        if (groups.length) pane.querySelector(".step2")?.classList.add("show");
        // 다른 앱이 기본으로 잡고 있는 형식이 남았으면 Windows 설정의 Aleph 페이지를 바로 연다
        // (Windows는 기본 앱을 사용자가 직접 고르게 하므로 앱이 대신 바꿀 수 없다)
        if (groups.length && status.groups.some((g) => g.enabled && g.default_count < g.count)) {
          api.openDefaultApps().catch(() => {});
        }
      } catch (e) {
        toast(`${t.assocFailed}: ${e}`, "error");
        applyBtn.disabled = removeBtn.disabled = false;
        applyBtn.textContent = t.apply;
      }
    };
    applyBtn.onclick = () => run([...picked], ctx, t.assocSaved);
    removeBtn.onclick = () => { picked.clear(); ctx = false; run([], false, t.assocRemoved); };

    const step2 = h("div", { class: "step2" },
      h("div", { class: "step2-title", text: t.step2Title }),
      h("div", { class: "step2-body", text: t.step2Body }),
      h("button", { class: "btn", onclick: () => api.openDefaultApps(), html: `${icon("external", 16)}<span>${t.openDefaultApps}</span>` }),
    );
    if (status.groups.some((g) => g.enabled && g.default_count < g.count)) step2.classList.add("show");

    pane.replaceChildren(
      status.path_ok ? h("span") : h("div", { class: "note", text: t.pathMoved }),
      h("div", { class: "set-group-title", text: t.fileAssoc }),
      h("div", { class: "set-intro", text: t.assocIntro }),
      list,
      h("div", { class: "set-card" },
        row(t.ctxMenu, toggle(ctx, (v) => { ctx = v; }), modernNote(status.modern_menu)),
      ),
      h("div", { class: "set-actions" }, removeBtn, applyBtn),
      step2,
    );
  };

  api.assocStatus().then((s) => {
    status = s;
    for (const g of s.groups) if (s.configured ? g.enabled : g.recommended) picked.add(g.id);
    ctx = s.configured ? s.context_menu : true;
    render();
  }).catch((e) => {
    pane.replaceChildren(h("div", { class: "note", text: String(e) }));
  });
  return pane;
}

export function openSettings(hooks: SettingsHooks, tab: Tab = "general") {
  const nav = h("nav", { class: "set-nav" });
  const body = h("div", { class: "set-body" });
  const tabs: [Tab, string, string][] = [
    ["general", t.general, "settings"],
    ["assoc", t.fileAssoc, "apps"],
  ];
  const show = (id: Tab) => {
    nav.querySelectorAll(".set-tab").forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.tab === id));
    body.replaceChildren(id === "general" ? generalPane(hooks) : assocPane());
  };
  for (const [id, label, ic] of tabs) {
    const b = h("button", { class: "set-tab", "data-tab": id, html: `${icon(ic, 20)}<span>${label}</span>` });
    b.onclick = () => show(id);
    nav.append(b);
  }
  const closeBtn = h("button", { class: "icon-btn set-close", title: t.close, html: icon("close", 18) });
  const m = modal(h("div", { class: "settings" },
    h("div", { class: "set-side" }, h("div", { class: "set-title", text: t.settings }), nav),
    body,
    closeBtn,
  ), { wide: true, className: "settings-modal" });
  closeBtn.onclick = () => m.close();
  show(tab);
}
