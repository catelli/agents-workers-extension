/**
 * Entrada da página Escritório — MVVM: model → viewmodel → view.
 */
import { OfficeViewModel } from "./viewmodel/OfficeViewModel.js";
import { OfficeView } from "./view/OfficeView.js";

// Measure header height and expose as CSS variable so the floating chat panel
// can position itself directly below, regardless of content/banner changes.
function syncChatTop() {
  const header = document.querySelector("header");
  const banner = document.getElementById("gw-banner");
  let h = header ? header.getBoundingClientRect().height : 48;
  if (banner && !banner.classList.contains("hidden")) {
    h += banner.getBoundingClientRect().height;
  }
  document.documentElement.style.setProperty("--chat-top", `${h + 8}px`);
}
syncChatTop();
new ResizeObserver(syncChatTop).observe(document.querySelector("header"));

const vm = new OfficeViewModel();
const view = new OfficeView(vm);
view.mount();
