import { createRoot } from "react-dom/client";

const isPrototype = () => import.meta.env.DEV && location.hash.startsWith("#prototype/day-zero");
const prototype = isPrototype();

// Vite leaves imported styles in the document after React unmounts.
window.addEventListener("hashchange", (event) => {
  if (prototype === isPrototype()) return;
  event.stopImmediatePropagation();
  location.reload();
});

async function mount(element: HTMLElement) {
  const root = createRoot(element);
  if (prototype) {
    const { DayZeroPrototype } = await import("./prototype/DayZeroPrototype.tsx");
    if (isPrototype()) root.render(<DayZeroPrototype />);
  } else {
    const { LegacyApp } = await import("./legacy-app.tsx");
    if (!isPrototype()) root.render(<LegacyApp />);
  }
}

const element = document.getElementById("root");
if (element) void mount(element);
