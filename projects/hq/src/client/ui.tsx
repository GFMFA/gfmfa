import { createContext, type FocusEvent, type MouseEvent, type PointerEvent } from "react";
import type { Start } from "../index.ts";
import type { Member } from "../records.ts";

export type Summary = NonNullable<Start["home"]>["spaces"][number];
export type ViewerIdentity = Pick<Member, "id" | "displayName" | "realName" | "avatar">;

export function spacePath(id: string) {
  return id === "commons" ? "/" : `/s/${id}`;
}

export const VisibleSpaces = createContext<Summary[]>([]);
export const CurrentMember = createContext<ViewerIdentity | undefined>(undefined);

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const units = ["字节", "KB", "MB", "GB", "TB"];

export function fileSize(bytes: number) {
  let size = bytes;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${number.format(size)} ${units[unit]}`;
}

export function formatDate(time: number) {
  return new Date(time).toLocaleString("zh-CN");
}

export function stamp(time: number) {
  const date = new Date(time);
  const now = new Date();
  const hours = [date.getHours(), date.getMinutes()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (date.toDateString() === now.toDateString()) return `今天 ${hours}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hours}`;
  return (
    (now.getFullYear() === date.getFullYear() ? "" : `${date.getFullYear()} 年 `) +
    (date.getMonth() + 1) +
    " 月 " +
    date.getDate() +
    " 日"
  );
}

export function Icon({
  d,
  size = 16,
  view = size,
  width = 1.5,
  className,
  round,
  transform,
}: {
  d: string;
  size?: number;
  view?: number;
  width?: number;
  className?: string;
  round?: boolean;
  transform?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox={`0 0 ${view} ${view}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap={round ? "round" : undefined}
      strokeLinejoin={round ? "round" : undefined}
    >
      <path d={d} transform={transform} />
    </svg>
  );
}

export function Mark({ path }: { path?: string }) {
  if (!path)
    return (
      <strong className="monogram" aria-hidden="true">
        H
      </strong>
    );
  return (
    <svg
      viewBox="0 0 16 16"
      width="20"
      height="20"
      fill="currentColor"
      className="mark"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

const typedCoordinates = globalThis.CSS?.supports?.("top", "attr(data-glide-top px, 0px)");

function withinGap(container: HTMLElement, x: number, y: number, margin = 28) {
  const coordinate = (key: string) =>
    Number.parseFloat(
      container.getAttribute(`data-glide-${key}`) ??
        container.style.getPropertyValue(`--glide-${key}`),
    );
  const top = coordinate("top");
  const left = coordinate("left");
  const width = coordinate("width");
  const height = coordinate("height");
  if (!width || !height || Number.isNaN(top) || Number.isNaN(left)) return false;
  const base = container.getBoundingClientRect();
  const vTop = base.top + container.clientTop + top - container.scrollTop;
  const vLeft = base.left + container.clientLeft + left - container.scrollLeft;
  return (
    x >= vLeft - margin &&
    x <= vLeft + width + margin &&
    y >= vTop - margin &&
    y <= vTop + height + margin
  );
}

function matchItem(container: HTMLElement, target: EventTarget | null, selector: string) {
  if (!(target instanceof Element) || !container.contains(target)) return null;
  // Toolbar and popover selectors resolve :scope against their container.
  if (selector.includes(":scope")) {
    for (const el of container.querySelectorAll<HTMLElement>(selector)) {
      if (el.contains(target)) return el;
    }
    return null;
  }
  // Keep the outermost match, as a container query in document order would.
  let item: HTMLElement | null = null;
  for (let el: Element | null = target; el && el !== container; el = el.parentElement) {
    if (el instanceof HTMLElement && el.matches(selector)) item = el;
  }
  return item;
}

function isOtherInteractive(container: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  const hit = target.closest("a, button, input, select, textarea, summary, [popover]");
  return !!hit && hit !== container && container.contains(hit);
}

export function glideHandlers(selector: string, options: { skip?: string } = {}) {
  function update(container: HTMLElement, item: HTMLElement | null) {
    if (!item || (options.skip && item.matches(options.skip)) || item.matches(":disabled")) {
      delete container.dataset.glide;
      return;
    }
    const entering = !container.dataset.glide;
    const base = container.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    const top = box.top - base.top - container.clientTop + container.scrollTop;
    const left = box.left - base.left - container.clientLeft + container.scrollLeft;
    const rect = { top, left, width: box.width, height: box.height };
    for (const [key, value] of Object.entries(rect)) {
      if (typedCoordinates) container.setAttribute(`data-glide-${key}`, String(value));
      else container.style.setProperty(`--glide-${key}`, `${value}px`);
    }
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
      if (event.pointerType === "touch") return;
      const container = event.currentTarget;
      const item = matchItem(container, event.target, selector);
      if (
        !item &&
        container.dataset.glide &&
        !isOtherInteractive(container, event.target) &&
        withinGap(container, event.clientX, event.clientY)
      )
        return;
      update(container, item);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const container = event.currentTarget;
      if (event.pointerType === "touch" || !container.dataset.glide) return;
      if (matchItem(container, event.target, selector)) return;
      if (
        !isOtherInteractive(container, event.target) &&
        !withinGap(container, event.clientX, event.clientY)
      )
        update(container, null);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
    onClick(event: MouseEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
    onFocus(event: FocusEvent<HTMLElement>) {
      if (event.target.matches(":focus-visible"))
        update(event.currentTarget, matchItem(event.currentTarget, event.target, selector));
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      update(event.currentTarget, null);
    },
  };
}
