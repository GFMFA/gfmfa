import type { FocusEvent, MouseEvent, PointerEvent } from "react";

export function glideHandlers(selector: string, options: { skip?: string } = {}) {
  function update(container: HTMLElement, target: EventTarget | null) {
    const item = target instanceof Element ? target.closest<HTMLElement>(selector) : null;
    if (
      !item ||
      !container.contains(item) ||
      (options.skip && item.matches(options.skip)) ||
      item.matches(":disabled")
    ) {
      container.style.removeProperty("--glide-visible");
      delete container.dataset.glide;
      return;
    }
    const entering = !container.dataset.glide;
    const base = container.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    container.style.setProperty("--glide-top", `${box.top - base.top}px`);
    container.style.setProperty("--glide-left", `${box.left - base.left}px`);
    container.style.setProperty("--glide-width", `${box.width}px`);
    container.style.setProperty("--glide-height", `${box.height}px`);
    container.style.setProperty("--glide-visible", "1");
    if (entering) {
      container.dataset.glide = "snap";
      // Wait for one painted frame in snap mode so ::before fades in at the target
      // coordinates instead of transitioning from (0, 0).
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (container.dataset.glide === "snap") container.dataset.glide = "move";
        });
      });
    }
  }
  return {
    onPointerOver(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== "touch") update(event.currentTarget, event.target);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
    onClick(event: MouseEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
    onFocus(event: FocusEvent<HTMLElement>) {
      if (event.target.matches(":focus-visible")) update(event.currentTarget, event.target);
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
  };
}
