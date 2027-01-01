import {
  createContext,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTask } from "./api.ts";
import { glideHandlers, Icon } from "./ui.tsx";

export function hidePopover(event: MouseEvent<HTMLElement>) {
  event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
}

export function MemberSearch({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <input
      type="search"
      className={className}
      aria-label="查找成员"
      placeholder="姓名、显示名或拼音"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function OptionMenu<T extends string>({
  label,
  items,
  value,
  select,
  filter,
}: {
  label: string;
  items: Record<T, string>;
  value: T;
  select: (key: T) => void;
  filter?: (key: T) => boolean;
}) {
  const keys = (Object.keys(items) as T[]).filter((k) => !filter || filter(k));
  return (
    <div className="end order">
      <Popover label={label} caption={items[value]}>
        {keys.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === value}
            onClick={(e) => {
              hidePopover(e);
              select(key);
            }}
          >
            {items[key]}
          </button>
        ))}
      </Popover>
    </div>
  );
}

export function DialogFooter({
  close,
  submit,
  disabled,
  cancelDisabled,
  destructive,
  onConfirm,
  prefix,
  className = "row",
}: {
  close: () => void;
  submit: string;
  disabled?: boolean;
  cancelDisabled?: boolean;
  destructive?: boolean;
  onConfirm?: () => void;
  prefix?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      {prefix}
      <button type="button" className="end" disabled={cancelDisabled} onClick={close}>
        取消
      </button>
      <button
        type={onConfirm ? "button" : "submit"}
        className={destructive ? "primary irreversible" : "primary"}
        disabled={disabled}
        onClick={onConfirm}
      >
        {submit}
      </button>
    </div>
  );
}

export function FormDialog({
  title,
  submit,
  busy,
  blocked,
  error,
  close,
  onSubmit,
  children,
}: {
  title: string;
  submit: string;
  busy?: boolean;
  blocked?: string;
  error?: string;
  close: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>, data: FormData) => void;
  children: ReactNode;
}) {
  return (
    <Dialog title={title} close={close}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onSubmit(event, new FormData(event.currentTarget));
        }}
      >
        {children}
        <ErrorText message={blocked || error} />
        <DialogFooter close={close} submit={submit} disabled={busy || !!blocked} />
      </form>
    </Dialog>
  );
}

export function Unavailable() {
  return (
    <div className="stack">
      <h2>此内容不可用</h2>
      <div>
        <a href="/">回到广场</a>
      </div>
    </div>
  );
}

// Loading a page's code and reading its content share one wait.
export const PageOpenedAt = createContext<number | null>(null);

// Later work (such as opening a composer) starts its own wait.
export function FirstLoad({ opened, children }: { opened: number | null; children: ReactNode }) {
  const [since, clear] = useState(opened);
  useEffect(() => clear(null), []);
  return <PageOpenedAt.Provider value={since}>{children}</PageOpenedAt.Provider>;
}

export type LoadingLayout =
  "rows" | "post" | "people" | "activity" | "files" | "folder" | "compact" | "settings" | "editor";

export function Loading({ layout = "rows", label }: { layout?: LoadingLayout; label?: string }) {
  const opened = useContext(PageOpenedAt);
  const [delay] = useState(() => (opened === null ? 180 : 180 - (performance.now() - opened)));
  const [visible, show] = useState(delay <= 0);
  useEffect(() => {
    if (delay <= 0) return;
    const timer = window.setTimeout(() => show(true), Math.ceil(delay));
    return () => window.clearTimeout(timer);
  }, [delay]);
  const post = layout === "post";
  const count = layout === "folder" ? 3 : layout === "compact" ? 1 : 4;
  return (
    <div
      role="status"
      aria-label={label ?? (post ? "正在加载帖子" : "正在加载列表")}
      style={{ visibility: visible ? undefined : "hidden" }}
    >
      {post ? (
        <div className="skeleton detail" aria-hidden="true">
          <div className="row">
            <i />
            <b className="end" />
          </div>
          <b />
          <i />
          <p />
          <p />
          <hr />
          <b />
          <hr />
          <i />
          <p />
          <p />
        </div>
      ) : layout === "editor" || layout === "settings" ? (
        <div className="skeleton stack" data-layout={layout} aria-hidden="true">
          <p />
          <b />
          {layout === "settings" && <i />}
          <b />
          <i className="end" />
        </div>
      ) : (
        <div className="skeleton rows" data-layout={layout} aria-hidden="true">
          {layout === "activity" && <b />}
          {Array.from({ length: count }, (_, i) => i + 1).map((line) => (
            <div key={line}>
              <p />
              <i />
              {layout === "activity" && <b />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ErrorText({ message, retry }: { message?: string; retry?: () => void }) {
  const notice = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Disabling a pending submit button can leave focus on the document.
    if (
      message &&
      document.activeElement === document.body &&
      notice.current?.closest("dialog[open]")
    )
      notice.current.focus();
  }, [message]);
  return message ? (
    <div className="error" role="alert" ref={notice} tabIndex={-1}>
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
  hideTitle,
  dismissOnOutside,
  children,
  close,
}: {
  title: string;
  hideTitle?: boolean;
  dismissOnOutside?: boolean;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog
      className="panel"
      closedby={dismissOnOutside ? "any" : "closerequest"}
      aria-labelledby={id}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        if (!event.currentTarget.querySelector('form[aria-busy="true"]')) close();
      }}
    >
      <h2 id={id} className={hideTitle ? "sr-only" : undefined}>
        {title}
      </h2>
      {children}
    </dialog>,
    document.body,
  );
}

export function Confirm({
  title,
  confirm,
  blocked,
  destructive,
  children,
  accept,
  close,
}: {
  title: string;
  confirm: string;
  blocked?: string;
  destructive?: boolean;
  children: ReactNode;
  accept: () => Promise<void>;
  close: () => void;
}) {
  const task = useTask();
  return (
    <Dialog title={title} close={close}>
      <div className="stack decision">
        {children}
        <ErrorText message={blocked || task.error} />
        <DialogFooter
          className="row wrap"
          close={close}
          submit={confirm}
          cancelDisabled={task.busy}
          disabled={task.busy || !!blocked}
          destructive={destructive}
          onConfirm={() =>
            task.run(async () => {
              await accept();
              close();
            })
          }
        />
      </div>
    </Dialog>
  );
}

export function MoreIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
      <circle cx="3.5" cy="9" r="1.4" />
      <circle cx="9" cy="9" r="1.4" />
      <circle cx="14.5" cy="9" r="1.4" />
    </svg>
  );
}

export function Popover({
  label,
  children,
  caption,
  className,
  preview = false,
  open,
  onOpenChange,
  onEscape,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onEscape?: () => void;
  preview?: boolean;
  label: string;
  children: ReactNode;
  caption?: ReactNode;
  className?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const menuGlide = glideHandlers(
    ":scope > button:enabled, :scope > :is(.extra-formats, .citation-page) > button:enabled",
  );
  useLayoutEffect(() => {
    if (open !== undefined) panel.current?.togglePopover(open);
  }, [open]);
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
      const above = at.top - height - 6;
      const below = at.bottom + 6;
      const top = below + height + 8 > innerHeight && above >= 8 ? above : below;
      menu.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && menu?.matches(":popover-open")) {
        e.preventDefault();
        menu.hidePopover();
        if (onEscape) onEscape();
        else trigger?.focus();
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
    const resize = new ResizeObserver(place);
    function unwatch() {
      resize.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", key);
    }
    function watch() {
      if (!menu?.matches(":popover-open")) return unwatch();
      place();
      resize.observe(menu);
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
      window.addEventListener("keydown", key);
    }
    if (preview) {
      trigger.addEventListener("pointerenter", show);
      trigger.addEventListener("pointerleave", hide);
      menu.addEventListener("pointerenter", keep);
      menu.addEventListener("pointerleave", hide);
    }
    menu.addEventListener("toggle", watch);
    watch();
    return () => {
      keep();
      trigger.removeEventListener("pointerenter", show);
      trigger.removeEventListener("pointerleave", hide);
      menu.removeEventListener("pointerenter", keep);
      menu.removeEventListener("pointerleave", hide);
      menu.removeEventListener("toggle", watch);
      unwatch();
    };
  }, [preview, onEscape]);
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
        {!preview && <span aria-hidden="true" className="chevron" />}
      </button>
      <span
        id={id}
        ref={panel}
        className={preview ? "panel popover" : "panel popover glide-y"}
        popover="auto"
        {...(preview ? {} : menuGlide)}
        onToggle={(e) => {
          if (e.newState !== "open" && panel.current) {
            panel.current.style.removeProperty("--glide-visible");
            delete panel.current.dataset.glide;
          }
          onOpenChange?.(e.newState === "open");
        }}
      >
        {children}
      </span>
    </>
  );
}

export function Switch<T extends string>({
  name,
  items,
  icons,
  active,
  select,
}: {
  name: string;
  items: Record<T, string>;
  icons?: Record<T, string>;
  active: T;
  select: (key: T) => void;
}) {
  const keys = Object.keys(items) as T[];
  const glide = glideHandlers("button:enabled", { skip: '[aria-pressed="true"]' });
  return (
    <fieldset className="switch glide-x" aria-label={name} {...glide}>
      <i
        aria-hidden="true"
        style={{
          width: `${100 / keys.length}%`,
          transform: `translateX(${100 * keys.indexOf(active)}%)`,
        }}
      />
      {keys.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === active}
          aria-label={items[key]}
          title={icons && items[key]}
          onClick={() => select(key)}
        >
          {icons ? <Icon d={icons[key]} size={18} round /> : items[key]}
        </button>
      ))}
    </fieldset>
  );
}
