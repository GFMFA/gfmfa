import { createRoot } from "react-dom/client";
import type { Start } from "../index.ts";
import { Admission } from "./Admission.tsx";
import { cleanDrafts, deviceStorage, saveScroll } from "./session.ts";
import "./theme.css";

document.documentElement.dataset.theme =
  deviceStorage(() => localStorage.getItem("theme")) ?? "light dark";
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
window.addEventListener("pagehide", () => {
  document.documentElement.hidden = true;
});
document.addEventListener(
  "click",
  (event) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || link.origin !== location.origin || link.target || event.metaKey || event.ctrlKey)
      return;
    saveScroll(event.detail === 0 ? link : undefined);
  },
  true,
);
const root = document.getElementById("root");
const meta = document.querySelector<HTMLMetaElement>('meta[name="hq"]');
if (!root || !meta) throw new Error("Missing HQ configuration");
const start: Start = JSON.parse(decodeURIComponent(meta.content));
meta.remove();
cleanDrafts(start.home);
const app = createRoot(root);
async function render(start: Start) {
  if (start.home) {
    const post = new URLSearchParams(location.search).get("post");
    const [{ default: Shell }, reading] = await Promise.all([
      import("./Shell.tsx"),
      post ? import("./Reader.tsx") : undefined,
    ]);
    app.render(
      <Shell name={start.name} mark={start.mark} home={start.home} reading={reading?.default} />,
    );
  } else app.render(<Admission start={start} />);
}
void render(start);

// On touch screens :active can arrive only on release. Observe the contact
// without taking over the browser's choice between scrolling and activation.
let contact: HTMLElement | null = null;
const passive = { passive: true, capture: true };
function release() {
  contact?.removeAttribute("data-touch");
  contact = null;
}
window.addEventListener(
  "pointerdown",
  (event) => {
    if (event.pointerType !== "touch") return;
    release();
    if (!event.isPrimary || !(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>(
      "button:enabled, a[href], summary, .choice:has(input:enabled)",
    );
    if (!target || target.closest('[inert], [aria-disabled="true"]')) return;
    contact = target;
    target.setAttribute("data-touch", "");
  },
  passive,
);
window.addEventListener(
  "pointermove",
  (event) => {
    if (
      contact &&
      event.pointerType === "touch" &&
      !contact.contains(document.elementFromPoint(event.clientX, event.clientY))
    )
      release();
  },
  passive,
);
for (const name of [
  "pointerup",
  "pointercancel",
  "lostpointercapture",
  "scroll",
  "visibilitychange",
])
  window.addEventListener(name, release, passive);
window.addEventListener("blur", release);
