import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTask } from "./api.ts";

export function Loading({ post = false }: { post?: boolean }) {
  const [visible, show] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => show(true), 180);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div
      role="status"
      aria-label={post ? "正在加载帖子" : "正在加载列表"}
      className={post ? "skeleton detail" : "skeleton"}
    >
      {post && (
        <>
          <div className="row">
            <i />
            <b className="end" />
          </div>
          <hr />
          <b />
          <i />
          <p />
          <p />
          <hr />
          <b />
          <hr />
        </>
      )}
      <i />
      <p />
      <p />
      <i />
    </div>
  );
}

export function ErrorText({ message, retry }: { message?: string; retry?: () => void }) {
  return message ? (
    <div className="error" role="alert">
      {message}{" "}
      {retry && (
        <button type="button" onClick={retry}>
          重试
        </button>
      )}
    </div>
  ) : null;
}

export function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return createPortal(
    <dialog
      className="panel"
      aria-labelledby={id}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>,
    document.body,
  );
}

export function Confirm({
  title,
  confirm,
  children,
  accept,
  close,
}: {
  title: string;
  confirm: string;
  children: ReactNode;
  accept: () => Promise<void>;
  close: () => void;
}) {
  const task = useTask();
  return (
    <Dialog title={title} close={close}>
      <div className="stack">
        {children}
        <ErrorText message={task.error} />
        <div className="row wrap">
          <button type="button" className="end" disabled={task.busy} onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={task.busy}
            onClick={() =>
              task.run(async () => {
                await accept();
                close();
              })
            }
          >
            {confirm}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function Popover({
  label,
  children,
  caption,
  className,
  preview = false,
}: {
  preview?: boolean;
  label: string;
  children: ReactNode;
  caption?: ReactNode;
  className?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const trigger = ref.current;
    const menu = panel.current;
    if (!trigger || !menu) return;
    function place() {
      if (!trigger || !menu?.matches(":popover-open")) return;
      const at = trigger.getBoundingClientRect();
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      menu.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - width - 8))}px`;
      menu.style.top = `${
        at.bottom + height + 10 > innerHeight && at.top > height + 8
          ? at.top - height - 6
          : at.bottom + 6
      }px`;
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && menu?.matches(":popover-open")) {
        e.preventDefault();
        menu.hidePopover();
        trigger?.focus();
      }
    }
    let leave: number | undefined;
    const keep = () => window.clearTimeout(leave);
    function show(event: PointerEvent) {
      if (
        !preview ||
        event.pointerType === "touch" ||
        !matchMedia("(pointer:fine) and (hover:hover)").matches
      )
        return;
      keep();
      if (!menu?.matches(":popover-open")) menu?.showPopover();
      place();
    }
    function hide(event: PointerEvent) {
      if (preview && event.pointerType !== "touch")
        leave = window.setTimeout(() => {
          if (!menu?.contains(document.activeElement)) menu?.hidePopover();
        }, 180);
    }
    trigger.addEventListener("pointerenter", show);
    trigger.addEventListener("pointerleave", hide);
    menu.addEventListener("pointerenter", keep);
    menu.addEventListener("pointerleave", hide);
    menu.addEventListener("toggle", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.addEventListener("keydown", key);
    return () => {
      keep();
      trigger.removeEventListener("pointerenter", show);
      trigger.removeEventListener("pointerleave", hide);
      menu.removeEventListener("pointerenter", keep);
      menu.removeEventListener("pointerleave", hide);
      menu.removeEventListener("toggle", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", key);
    };
  }, [preview]);
  return (
    <>
      <button
        ref={ref}
        className={className ?? "cap"}
        aria-label={label}
        type="button"
        popoverTarget={id}
        popoverTargetAction={preview ? "show" : "toggle"}
      >
        {caption ?? label}
        {!preview && <span aria-hidden="true"> ▾</span>}
      </button>
      <span id={id} ref={panel} className="panel popover" popover="auto">
        {children}
      </span>
    </>
  );
}

export function Switch<T extends string>({
  name,
  items,
  active,
  select,
}: {
  name: string;
  items: Record<T, string>;
  active: T;
  select: (key: T) => void;
}) {
  const keys = Object.keys(items) as T[];
  return (
    <fieldset className="switch" aria-label={name}>
      <i
        aria-hidden="true"
        style={{
          width: `calc((100% - 6px) / ${keys.length})`,
          transform: `translateX(${100 * keys.indexOf(active)}%)`,
        }}
      />
      {keys.map((key) => (
        <button key={key} type="button" aria-pressed={key === active} onClick={() => select(key)}>
          {items[key]}
        </button>
      ))}
    </fieldset>
  );
}
