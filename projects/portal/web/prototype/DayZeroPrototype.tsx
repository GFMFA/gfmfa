// Three throwaway Day-0 layouts share one session at ?variant=A|B|C#prototype/day-zero.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PrototypeSwitcher } from "./PrototypeSwitcher.tsx";
import { usePrototypeStore } from "./store.ts";
import type { Action, PrototypeController, Variant } from "./types.ts";
import { VariantA } from "./variants/VariantA.tsx";
import { VariantB } from "./variants/VariantB.tsx";
import { VariantC } from "./variants/VariantC.tsx";

export type ViewportMode = "desktop" | "mobile";

export function DayZeroPrototype() {
  const ctrl = usePrototypeStore();
  const { actorMode, organization, theme, toast } = ctrl.state;
  const embedded = new URL(location.href).searchParams.get("embedded") === "1";
  const [variant, setVariant] = useState<Variant>(() => {
    const value = new URL(location.href).searchParams.get("variant");
    return value === "B" || value === "C" ? value : "A";
  });
  const [viewportMode, setViewportMode] = useState<ViewportMode>(() => {
    if (embedded) return "desktop";
    return new URL(location.href).searchParams.get("viewport") === "mobile" ? "mobile" : "desktop";
  });
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameSrc, setFrameSrc] = useState(
    () => `/?variant=${variant}&embedded=1#prototype/day-zero`,
  );
  const View = { A: VariantA, B: VariantB, C: VariantC }[variant];
  const preview = actorMode === "invite-preview";

  useLayoutEffect(() => {
    document.title = preview ? "受邀加入" : organization.productName;
    document.documentElement.lang = "zh-CN";
    if (embedded) document.documentElement.dataset.embedded = "true";
    else delete document.documentElement.dataset.embedded;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const resolved = theme === "system" ? (mq.matches ? "dark" : "light") : theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [embedded, preview, organization.productName, theme]);

  const { dispatch } = ctrl;
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => dispatch({ type: "dismiss" }), 3000);
    return () => window.clearTimeout(timer);
  }, [toast, dispatch]);

  function change(next: Variant) {
    const url = new URL(location.href);
    url.searchParams.set("variant", next);
    history.replaceState(history.state, "", url);
    setVariant(next);
    if (viewportMode === "mobile") {
      frameRef.current?.contentWindow?.postMessage(
        { type: "dz-variant", variant: next },
        window.location.origin,
      );
    }
  }

  function toggleViewport() {
    if (embedded) return;
    const next: ViewportMode = viewportMode === "mobile" ? "desktop" : "mobile";
    const url = new URL(location.href);
    if (next === "mobile") {
      url.searchParams.set("viewport", "mobile");
      setFrameSrc(`/?variant=${variant}&embedded=1#prototype/day-zero`);
    } else {
      url.searchParams.delete("viewport");
    }
    history.replaceState(history.state, "", url);
    setViewportMode(next);
  }

  // Embedded mobile iframe: receive variant/action updates from outer bar & forward ArrowLeft/Right
  useEffect(() => {
    if (!embedded) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !event.data || typeof event.data !== "object")
        return;
      if (event.data.type === "dz-variant") {
        const next = event.data.variant;
        if (next === "A" || next === "B" || next === "C") setVariant(next);
      } else if (event.data.type === "dz-action" && event.data.action) {
        dispatch(event.data.action as Action);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("input,textarea,select,[contenteditable]")
      )
        return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      window.parent.postMessage(
        { type: "dz-cycle", step: event.key === "ArrowLeft" ? -1 : 1 },
        window.location.origin,
      );
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKey);
    };
  }, [embedded, dispatch]);

  // Outer window: receive ArrowLeft/Right cycles forwarded from embedded mobile iframe
  useEffect(() => {
    if (embedded) return;
    const order: Variant[] = ["A", "B", "C"];
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !event.data || typeof event.data !== "object")
        return;
      if (event.data.type === "dz-cycle" && typeof event.data.step === "number") {
        const next =
          order[(order.indexOf(variant) + event.data.step + order.length) % order.length];
        change(next);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });

  const switcherCtrl: PrototypeController =
    viewportMode === "mobile"
      ? {
          ...ctrl,
          dispatch: (action: Action) => {
            dispatch(action);
            frameRef.current?.contentWindow?.postMessage(
              { type: "dz-action", action },
              window.location.origin,
            );
          },
        }
      : ctrl;

  function syncFrameOnLoad() {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: "dz-variant", variant }, window.location.origin);
    win.postMessage(
      { type: "dz-action", action: { type: "theme", theme } },
      window.location.origin,
    );
    if (actorMode === "invite-preview") {
      win.postMessage(
        { type: "dz-action", action: { type: "invite-preview" } },
        window.location.origin,
      );
      win.postMessage(
        { type: "dz-action", action: { type: "select-invite", code: ctrl.state.activeInviteCode } },
        window.location.origin,
      );
    } else if (ctrl.state.actorId) {
      win.postMessage(
        { type: "dz-action", action: { type: "actor", memberId: ctrl.state.actorId } },
        window.location.origin,
      );
    }
  }

  return (
    <>
      {viewportMode === "mobile" && !embedded ? (
        <div className="dz-mobile-stage">
          <style>{`
            .dz-mobile-stage{min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:18px 16px 88px;box-sizing:border-box;background:#e8ecf2}
            [data-theme="dark"] .dz-mobile-stage{background:#0e1014}
            .dz-mobile-frame{width:375px;height:min(812px,calc(100dvh - 108px));border:1px solid rgba(15,23,42,.16);border-radius:20px;background:#fff;box-shadow:0 16px 42px rgba(15,23,42,.14);overflow:hidden}
            [data-theme="dark"] .dz-mobile-frame{border-color:rgba(255,255,255,.14);background:#17171a;box-shadow:0 16px 42px rgba(0,0,0,.45)}
          `}</style>
          <iframe
            ref={frameRef}
            className="dz-mobile-frame"
            title="手机端预览（375 px）"
            src={frameSrc}
            onLoad={syncFrameOnLoad}
          />
        </div>
      ) : (
        <View key={preview ? "invite-preview" : ctrl.state.actorId} ctrl={ctrl} />
      )}
      {import.meta.env.DEV && !embedded && (
        <PrototypeSwitcher
          ctrl={switcherCtrl}
          variant={variant}
          viewportMode={viewportMode}
          onChange={change}
          onToggleViewport={toggleViewport}
        />
      )}
    </>
  );
}
