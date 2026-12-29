import { createRoot } from "react-dom/client";
import type { Start } from "../index.ts";
import { Admission } from "./Admission.tsx";
import { cleanDrafts, deviceStorage } from "./session.ts";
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
    history.replaceState({ ...history.state, readingY: scrollY }, "");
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
    app.render(<Shell name={start.name} home={start.home} reading={reading?.default} />);
  } else app.render(<Admission start={start} />);
}
void render(start);
