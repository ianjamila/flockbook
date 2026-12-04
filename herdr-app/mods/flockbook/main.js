// Flockbook for herdr-app: one mod, four views. The layout picks the view with props.view
// ("top", "side", "chat", "needs", "finished", "overview", "tabs"; "settings", "sessions" (Resume sessions) and "rename" are dialogs; "new" is the + menu popup). One folder, because a mod cannot import another mod's files.
// The layout root's "toast": "flockbook" makes it Herdr's notes too: those props have no view, only {title, body, …, overlay}.
import { View, div } from "gpui-kit";
import { theme, props } from "herdr";
import { TopView } from "./top.js";
import { SideView } from "./side.js";
import { ChatView } from "./chat.js";
import { NeedsView } from "./needs.js";
import { FinishedView } from "./finished.js";   // owner 11-27: hand-off tabs with their re-entry prompts
import { TermBar } from "./termbar.js";
import { TermGrip, TermResize } from "./termresize.js";
import { OverviewView } from "./overview.js";
import { NewView } from "./newmenu.js";   // s41: the + menu, one Claude row per account
import { MenuView } from "./menu.js";
import { SettingsView } from "./settings.js";
import { ToastView } from "./alerts.js";   // owner 11-19: notes that name the task, per-kind switches
import { TabsView } from "./tabs.js";
import { SummaryView } from "./summary.js";
import { SessionsView } from "./sessions.js";
import { RenameView } from "./rename.js";   // owner 12-04: a tab's rename box with its current name in it
import { keepSelectionAccent } from "./selection.js";
import { withSnapshot } from "./parked.js";

const VIEWS = { top: TopView, side: SideView, chat: ChatView, needs: NeedsView, finished: FinishedView, termbar: TermBar, termgrip: TermGrip, termresize: TermResize, overview: OverviewView, menu: MenuView, settings: SettingsView, tabs: TabsView, summary: SummaryView, sessions: SessionsView, rename: RenameView, new: NewView, toast: ToastView };
// A note from Herdr (the layout's "toast"): no view prop, a title (README: {title, body, level, icon, action, timeout, overlay}).
export const viewName = (p) => p?.view ?? (p && typeof p.title === "string" && p.overlay ? "toast" : undefined);

export default class Flockbook extends View {
  // The block's props come from props(); init's first argument is not them.
  init(_props, cx) {
    const name = viewName(props());
    const Impl = VIEWS[name];
    this.name = name;
    this.view = Impl ? new Impl(cx) : null;
    // Selected text in the kit's boxes drawn in the theme's selection blue (selection.js; owner 11-12 s14). The kit
    // palette is the app's, so the top bar's copy keeps it; Herdr resets it on a theme change, hence the timer.
    if (name === "top") {
      cx?.spawn?.(async (cx) => keepSelectionAccent(cx));
      cx?.timer?.every(3000, (cx) => keepSelectionAccent(cx));
    }
  }

  async close(cx) { await this.view?.close?.(cx); }

  render(cx) {
    // Every view draws from one snapshot of Herdr's lists (parked.js withSnapshot; the heavy views also wrap their own).
    if (this.view) return withSnapshot(() => this.view.render(cx));
    const t = theme();
    return div().size_full().p(12).text_color(t.muted)
      .child(`Flockbook: unknown view "${this.name}". Use one of ${Object.keys(VIEWS).join(", ")}.`);
  }
}
