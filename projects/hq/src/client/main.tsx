import "./theme.css";
import { createRoot } from "react-dom/client";
import type { Start } from "../index.ts";
import { scopeDigest } from "../recognition.ts";
import { seedInitial, setScopeDigest } from "./api.ts";
import { installRouter } from "./router.ts";
import Shell from "./Shell.tsx";
import { cleanDrafts, deviceStorage } from "./session.ts";

document.documentElement.dataset.theme =
  deviceStorage(() => localStorage.getItem("theme")) ?? "light dark";
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
window.addEventListener("pagehide", () => {
  document.documentElement.hidden = true;
});
installRouter();
const root = document.getElementById("root");
const seed = document.getElementById("hq-start");
if (!root || !seed?.textContent) throw new Error("Missing HQ configuration");
const start: Start = JSON.parse(seed.textContent);
seed.remove();
cleanDrafts(start.home);
seedInitial(start.initial, start.home?.revision ?? 0);
if (start.home) setScopeDigest(scopeDigest(start.home.me, start.home.spaces));
const app = createRoot(root);
async function render(start: Start) {
  if (start.home) {
    const post = new URLSearchParams(location.search).get("post");
    const reading = post ? await import("./Reader.tsx") : undefined;
    app.render(
      <Shell name={start.name} mark={start.mark} home={start.home} reading={reading?.default} />,
    );
  } else {
    const { Admission } = await import("./Admission.tsx");
    app.render(<Admission start={start} />);
  }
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
