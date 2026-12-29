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
