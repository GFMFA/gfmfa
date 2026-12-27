import { useEffect, useState } from "react";
import { displayMemberName } from "./store.ts";
import type { PrototypeController, Variant } from "./types.ts";

const variants: Variant[] = ["A", "B", "C"];
const labels = { A: "素纸松墨", B: "石板钴蓝", C: "云雾墨靛" };
export function PrototypeSwitcher({
  ctrl,
  variant,
  viewportMode,
  onChange,
  onToggleViewport,
}: {
  ctrl: PrototypeController;
  variant: Variant;
  viewportMode: "desktop" | "mobile";
  onChange: (variant: Variant) => void;
  onToggleViewport: () => void;
}) {
  const { state, dispatch } = ctrl;
  const [open, setOpen] = useState(false);
  const preview = state.actorMode === "invite-preview";
  function cycle(step: number) {
    onChange(variants[(variants.indexOf(variant) + step + variants.length) % variants.length]);
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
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
      if (event.key === "Escape") setOpen(false);
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      cycle(event.key === "ArrowLeft" ? -1 : 1);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <aside className="dz-switch" aria-label="原型切换">
      <style>{`
 .dz-switch{position:fixed;bottom:max(14px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);z-index:9999;width:max-content;max-width:calc(100vw - 24px);font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei UI",sans-serif;color:#f5f7fb;color-scheme:dark}
 .dz-switch nav,.dz-switch section,.dz-switch output{display:flex;align-items:center;justify-content:center;gap:4px;background:rgba(20,24,33,.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);padding:4px 6px;border-radius:999px;box-shadow:0 8px 28px rgba(10,14,24,.24),0 0 0 1px rgba(255,255,255,.14)}
 .dz-switch nav{flex-wrap:wrap}
 .dz-switch button,.dz-switch select{font:inherit;color:inherit;border:none;padding:5px 10px;background:rgba(255,255,255,.09);border-radius:999px;cursor:pointer;transition:background-color .16s ease,color .16s ease}
 .dz-switch button:hover,.dz-switch select:hover{background:rgba(255,255,255,.18)}
 .dz-switch button:focus-visible,.dz-switch select:focus-visible{outline:2px solid #93c5fd;outline-offset:1px}
 .dz-switch button[aria-pressed=true],.dz-switch button[aria-expanded=true]{background:#f5f7fb;color:#141821}
 .dz-switch strong,.dz-switch span{padding:0 8px;font-weight:600;letter-spacing:-.01em}
 .dz-switch section,.dz-switch output{position:absolute;bottom:calc(100% + 10px);left:50%;transform:translateX(-50%);width:min(300px,85vw);border-radius:16px;box-sizing:border-box;padding:12px;flex-direction:column;align-items:stretch;max-height:70dvh;overflow:auto;justify-content:flex-start}
 .dz-switch label{display:flex;align-items:center;justify-content:space-between;padding:4px}
 .dz-switch output{text-align:center}
 `}</style>
      {!preview && open && (
        <section aria-label="场景设置">
          <label>
            当前成员
            <select
              value={state.actorId}
              onChange={(e) => dispatch({ type: "actor", memberId: e.target.value })}
            >
              {ctrl.searchMembers("").map((m) => (
                <option key={m.id} value={m.id}>
                  {displayMemberName(m)}
                  {m.displayName && m.displayName !== m.realName ? `（${m.realName}）` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            外观
            <select
              value={state.theme}
              onChange={(e) => {
                const theme = e.target.value;
                if (theme === "system" || theme === "light" || theme === "dark")
                  dispatch({ type: "theme", theme });
              }}
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              dispatch({ type: "invite-preview" });
            }}
          >
            邀请预览
          </button>
          {state.spaces.some((v) => v.id === "sp-prep" && v.visibility === "private") && (
            <button type="button" onClick={() => dispatch({ type: "revoke-private" })}>
              撤销私密空间访问权限
            </button>
          )}
          <button
            type="button"
            aria-pressed={state.uploadStall}
            onClick={() => dispatch({ type: "upload-stall" })}
          >
            模拟上传停滞
          </button>
          <button type="button" onClick={() => dispatch({ type: "reset" })}>
            重置场景
          </button>
          {state.toast && <span aria-live="polite">{state.toast}</span>}
        </section>
      )}
      {!preview && !open && state.toast && <output>{state.toast}</output>}
      <nav>
        {preview ? (
          <>
            <span>邀请预览</span>
            <select
              aria-label="切换演示邀请链接状态"
              value={state.activeInviteCode}
              onChange={(e) => dispatch({ type: "select-invite", code: e.target.value })}
            >
              {state.invitePreviews.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => dispatch({ type: "return" })}>
              返回工作台
            </button>
            {variants.map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={variant === v}
                onClick={() => onChange(v)}
              >
                {v}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={viewportMode === "mobile"}
              aria-label="切换手机端和桌面端"
              onClick={onToggleViewport}
            >
              {viewportMode === "mobile" ? "桌面端" : "手机端"}
            </button>
          </>
        ) : (
          <>
            <button type="button" aria-label="上一个方案" onClick={() => cycle(-1)}>
              ←
            </button>
            <strong>
              {variant} · {labels[variant]}
            </strong>
            <button type="button" aria-label="下一个方案" onClick={() => cycle(1)}>
              →
            </button>
            <button
              type="button"
              aria-pressed={viewportMode === "mobile"}
              aria-label="切换手机端和桌面端"
              onClick={onToggleViewport}
            >
              {viewportMode === "mobile" ? "桌面端" : "手机端"}
            </button>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
              场景
            </button>
          </>
        )}
      </nav>
    </aside>
  );
}
