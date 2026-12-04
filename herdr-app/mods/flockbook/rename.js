// The "rename" dialog (owner 12-04, items 6–7): a double-click on a tab, its menu's Rename… and ⌘⇧K open it with the
// tab's current label in a text box, selected, so it can be copied, edited or replaced. Herdr's own rename box starts
// empty, and the old double-click kept the topic as the name at once (it then never followed the session again).
// Enter or Save keeps the text as the tab's name; an empty box gives the naming back to the session (Herdr's automatic
// name, `tab.rename` with ""); Esc, a click beside it or Cancel closes it with the name unchanged.
import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { theme, props, run, closeOverlay } from "herdr";

// What Save does with the box's text: the tab's new name, "" (the session names it again), or null (nothing to do:
// an auto-named tab saved as it is shown stays auto-named, so it keeps following its session).
export function renameTo(text, { name = "", auto = false } = {}) {
  const v = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!v) return auto ? null : "";
  if (auto && v === name) return null;
  return v;
}

export class RenameView {
  constructor(cx) {
    const p = props() ?? {};
    this.tab = p.tab ?? null;
    this.name = String(p.name ?? "");
    this.auto = Boolean(p.auto);
    this.input = InputState.new({ placeholder: "Empty: the session names it again", value: this.name });
    this.input.on("submit", () => this.save());
    // Focused and selected once the dialog is up (sessions.js focuses its search box the same way).
    cx?.timer?.after?.(120, () => { this.input.focus?.(); this.input.set_selected_range?.({ start: 0, end: this.name.length }); });
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  save() {
    const to = renameTo(this.input.value(), { name: this.name, auto: this.auto });
    if (this.tab && to !== null) run("tab.rename", { id: this.tab, name: to });
    this.close();
  }

  render(_cx) {
    const t = theme();
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, on, primary = false) => div().id(id).px(14).h(30).flex().items_center().rounded(8).text_size(13)
      .bg(primary ? t.accent : t.chrome).text_color(primary ? t.background : t.foreground).border(1).border_color(primary ? t.accent : t.border)
      .hover((s) => s.opacity(0.9)).on_mouse_down("left", stop).on_click(on).child(label);
    const hint = this.auto ? "It follows its session now. Type a name to fix it (the tab menu’s Keep name keeps this one)." : "Empty: the session names it again.";
    return v_flex().id("rename").size_full().p(20).gap(12).bg(t.raised)
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Rename tab"))
      .child(Input.new(this.input).w_full())
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(hint))
        .child(button("rename-cancel", "Cancel", () => this.close()))
        .child(button("rename-save", "Save", () => this.save(), true)));
  }
}
