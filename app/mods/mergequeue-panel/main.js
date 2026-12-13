// The Merge queue panel: the open pull requests of a repo with their state, the session that owns
// each one, and the latest merges. It only shows what `mergequeue json` says (read every 45 s by
// the tab bar mod, see mods/tabs-pending/mergequeue.js) and never changes anything on GitHub.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, exec, run, terminals } from "herdr";
import { KEY, SCHEMA, colorOf, ago, sinceRead, progress, whatsHappening, jobUrl, summaryOf } from "./mergequeue-source.js";

const readState = () => { const s = shared(KEY); return s && s.schema === SCHEMA ? s : { data: null, fetched_ms: 0, error: null, loading: false }; };
const isUrl = (u) => typeof u === "string" && /^https:\/\/\S+$/.test(u);

export default class MergeQueuePanel extends View {
  init(_props, cx) {
    this.showMerged = true;
    this.copied = null;
    // The clock on the screen ("hace 12 s", the CI timers) moves between reads.
    cx.timer.every(5000, (cx) => cx.notify());
  }

  open(url) {
    if (!isUrl(url)) return;
    exec("sh", ["-c", 'if command -v open >/dev/null 2>&1; then open "$1"; else xdg-open "$1"; fi', "mergequeue", url]).catch(() => {});
  }

  copy(pr, cx) {
    if (!isUrl(pr.url)) return;
    exec("sh", ["-c", 'if command -v pbcopy >/dev/null 2>&1; then printf "%s" "$1" | pbcopy; elif command -v wl-copy >/dev/null 2>&1; then printf "%s" "$1" | wl-copy; else printf "%s" "$1" | xclip -selection clipboard; fi', "mergequeue", pr.url]).catch(() => {});
    this.copied = pr.number;
    cx.timer.after(1500, (cx) => { if (this.copied === pr.number) this.copied = null; cx.notify(); });
    cx.notify();
  }

  // The live terminal named like the owner session, if this app can see it.
  terminalOf(pr) {
    const name = pr.owner?.session;
    return name ? terminals().find((t) => t.state === "live" && t.name === name) ?? null : null;
  }

  card(pr, t, extra) {
    const kind = pr.state?.kind ?? "", color = t[colorOf(kind)], problem = Boolean(pr.state?.is_problem);
    const owner = pr.owner?.session, term = this.terminalOf(pr);
    const chip = (text, c) => div().px(5).h(16).flex_none().flex().items_center().rounded(4).text_size(10).font_semibold().bg(c).opacity(0.9).text_color(t.background).child(text);
    const action = (id, icon, label, fn) => h_flex().id(id).h(26).px(8).gap(5).items_center().rounded(7).flex_none().text_size(11.5).cursor_pointer()
      .border_1().border_color(t.border).bg(t.surface).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)).child(svg(icon).size(12)).child(label);
    const prog = kind === "ci" ? progress(pr, extra) : null;
    const job = jobUrl(pr);
    return v_flex().id(`pr-${pr.number}`).w_full().p(12).gap(7).rounded(10).bg(t.surface).border_1().border_color(problem ? t.blocked : t.border)
      .child(h_flex().gap(8).items_center()
        .child(chip(`${pr.state?.icon ?? ""} ${pr.state?.label ?? kind}`.trim(), color))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${pr.number}`))
        .when(pr.draft, (el) => el.child(chip("borrador", t.dim)))
        .child(div().flex_1())
        .when(Boolean(owner), (el) => el.child(h_flex().gap(5).min_w(0).items_center().tooltip(term ? "Sesión dueña (viva)" : "Sesión dueña, deducida de la rama")
          .child(div().size(6).rounded(3).flex_none().bg(pr.owner?.live || term ? t.done : t.dim))
          .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(owner)))))
      .child(div().id(`pr-title-${pr.number}`).w_full().text_size(13).text_color(t.foreground).cursor_pointer().hover((s) => s.text_color(t.accent))
        .on_click(() => this.open(pr.url)).child(pr.title))
      .when(Boolean(prog), (el) => el.child(h_flex().gap(8).items_center()
        .child(div().flex_1().h(4).rounded(2).overflow_hidden().bg(t.raised).child(div().h(4).rounded(2).bg(prog.over ? t.blocked : t.working).w(`${Math.max(2, prog.percent)}%`)))
        .child(div().flex_none().text_size(11).text_color(prog.over ? t.blocked : t.dim).child(prog.text))))
      .child(div().w_full().text_size(11.5).text_color(problem ? t.blocked : t.dim).child(prog ? (pr.ci?.running?.name ?? "CI") : whatsHappening(pr, extra)))
      .when(pr.base_allowed === false, (el) => el.child(div().w_full().text_size(11.5).text_color(t.blocked).child(`! El CI no arrancará: la base ${pr.base} no está entre las permitidas`)))
      .child(div().w_full().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${pr.head} → ${pr.base}${pr.review ? ` · ${String(pr.review).toLowerCase()}` : ""}`))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(action(`open-${pr.number}`, "mods/mergequeue-panel/link.svg", "Abrir PR", () => this.open(pr.url)))
        .child(action(`copy-${pr.number}`, "mods/mergequeue-panel/copy.svg", this.copied === pr.number ? "Copiado" : "Copiar URL", (cx) => this.copy(pr, cx)))
        .when(isUrl(job) && job !== pr.url, (el) => el.child(action(`job-${pr.number}`, "mods/mergequeue-panel/link.svg", kind === "failed" ? "Ver job" : "Ver CI", () => this.open(job))))
        .when(Boolean(term), (el) => el.child(action(`term-${pr.number}`, "mods/pending-panel/terminal.svg", "Sesión", () => run("agent.focus", { terminal: term.address })))));
  }

  merged(m, t, extra) {
    return h_flex().id(`merged-${m.number}`).w_full().min_h(26).px(8).py(4).gap(7).items_start().rounded(7).text_size(11.5).text_color(t.muted)
      .hover((s) => s.bg(t.hover)).cursor_pointer().on_click(() => this.open(m.url))
      .child(svg("mods/pending-panel/check.svg").size(11).mt(4).flex_none().text_color(t.done))
      .child(div().flex_none().text_color(t.dim).child(`#${m.number}`))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(m.title))
      .child(div().flex_none().text_color(t.dim).child(ago((m.age_seconds ?? 0) + extra).replace("hace ", "")));
  }

  render(cx) {
    const t = theme(), now = Date.now();
    const st = readState(), data = st.data, extra = sinceRead(st.fetched_ms, now);
    const prs = data?.prs ?? [], merged = data?.merged ?? [];
    const head = h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Merge queue"))
      .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(data?.repo ? data.repo.split("/").pop() : ""))
      .child(div().id("mq-refresh").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().tooltip("Actualizar ahora")
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { run("tabs-pending.queue-refresh"); cx.notify(); })
        .child(st.loading ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900) : svg("mods/mergequeue-panel/refresh.svg").size(13)));
    const status = !data ? (st.loading || !st.error ? "Leyendo la cola…" : "") : `${summaryOf(data)} · ${ago((data.age_seconds ?? 0) + extra)}`;
    const banner = st.error && (data
      ? div().mx(8).mb(8).px(10).py(6).rounded(8).border_1().border_color(t.blocked).text_size(11.5).text_color(t.blocked).child(`No se pudo actualizar: ${st.error.text}`)
      : null);
    return v_flex().id("mq").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(head)
      .child(div().px(14).py(7).flex_none().text_size(11.5).text_color(t.dim).child(status))
      .when(Boolean(banner), (el) => el.child(banner))
      .child(v_flex().id("mq-list").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(8).gap(8)
        .when(!data && Boolean(st.error), (el) => el.child(div().p(10).text_size(12).text_color(t.blocked).child(st.error.text)))
        .children(prs.map((pr) => this.card(pr, t, extra)))
        .when(Boolean(data) && prs.length === 0, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child(`No hay PR abiertos en ${data.repo}.`)))
        .when(merged.length > 0, (el) => el.child(v_flex().w_full().gap(2).pt(6)
          .child(h_flex().id("mq-merged-head").h(24).px(8).gap(6).items_center().text_size(11).font_medium().text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.showMerged = !this.showMerged; cx.notify(); })
            .child(div().child("Últimos fusionados")).child(div().child(String(merged.length))).child(div().flex_1())
            .child(svg(`mods/workspace-chrome/chevron-${this.showMerged ? "down" : "right"}.svg`).size(11).text_color(t.dim)))
          .when(this.showMerged, (el) => el.children(merged.slice(0, 10).map((m) => this.merged(m, t, extra)))))));
  }
}
