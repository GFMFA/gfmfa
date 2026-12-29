import { type SubmitEvent, useLayoutEffect, useRef, useState } from "react";
import type { Start } from "../index.ts";
import { call, HttpError } from "./api.ts";
import { Mark } from "./Mark.tsx";
import "./identity.css";

const invalid = {
  expired: "邀请已过期",
  revoked: "邀请已撤销",
  exhausted: "邀请名额已用完",
  unavailable: "此邀请不可用",
};

export function Resend({ busy, send }: { busy: boolean; send: () => void }) {
  const [seconds, setSeconds] = useState(60);
  useLayoutEffect(() => {
    const until = Date.now() + 60000;
    const id = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setSeconds(left);
      if (!left) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <button className="end" type="button" disabled={busy || seconds > 0} onClick={send}>
      {seconds ? `${seconds} 秒后可重发` : "重新获取验证码"}
    </button>
  );
}

export function Admission({ start }: { start: Start }) {
  const invite = start.invitation;
  const status = invite && invite.state !== "valid" ? invalid[invite.state] : null;
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<number>();
  const [verified, setVerified] = useState<{ proof: string; name: string; mark: string }>();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (verified || sent || error || field.current?.value) field.current?.select();
  }, [sent, error, verified]);

  async function verify(code: string) {
    const result = await call("verifyCode", { email, code, invitation: invite?.id });
    if (!result.proof) return false;
    setVerified({ proof: result.proof, name: result.name, mark: result.mark });
    return true;
  }
  async function send() {
    await call("requestCode", { email, invitation: invite?.id });
    setSent(Date.now());
  }
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    setBusy(true);
    setError(undefined);
    try {
      if (verified) {
        await call("join", {
          proof: verified.proof,
          realName: value("realName"),
          displayName: value("displayName"),
        });
      } else if (!sent) {
        await send();
        return;
      } else if (await verify(value("code"))) return;
      location.replace(invite ? "/" : location.href);
    } catch (failure) {
      setError(failure as Error);
    } finally {
      setBusy(false);
    }
  }
  const title = verified ? `加入 ${verified.name}` : invite ? "受邀加入 HQ" : "邮箱验证码登录";
  return (
    <main className="standalone">
      <div className="frame foyer">
        <div className="points" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
        <form className="panel admission" onSubmit={submit}>
          <header className="row">
            <Mark path={verified?.mark ?? start.mark} />
            <h1>{title}</h1>
            {!invite && <span className="end muted">{start.name}</span>}
          </header>
          {status ? (
            <p>{status}，请联系组织管理员重新邀请。</p>
          ) : (
            <>
              <Fields
                key={sent}
                field={field}
                busy={busy}
                joining={!!verified}
                sent={!!sent}
                invited={!!invite}
                email={email}
                change={setEmail}
              />
              {error && (
                <p role="alert" className="error">
                  {error.message}
                  {invite && error instanceof HttpError && [403, 409].includes(error.status) && (
                    <a href={location.pathname}>重新检查邀请</a>
                  )}
                </p>
              )}
              <button type="submit" className="primary" aria-busy={busy} disabled={busy}>
                {verified ? "完成加入" : sent ? "验证邮箱" : "获取验证码"}
              </button>
              {sent && (
                <div className="row code-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setSent(undefined);
                      setVerified(undefined);
                      setError(undefined);
                    }}
                  >
                    更换邮箱
                  </button>
                  {!verified && (
                    <Resend
                      key={sent}
                      busy={busy}
                      send={async () => {
                        setBusy(true);
                        setError(undefined);
                        try {
                          await send();
                        } catch (e) {
                          setError(e as Error);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    />
                  )}
                </div>
              )}
              {!verified && <Hint sent={!!sent} invited={!!invite} />}
            </>
          )}
        </form>
      </div>
    </main>
  );
}

function Fields({
  field,
  busy,
  joining,
  sent,
  invited,
  email,
  change,
}: {
  field: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  joining: boolean;
  sent: boolean;
  invited: boolean;
  email: string;
  change: (email: string) => void;
}) {
  return (
    <>
      {joining ? (
        <>
          <p className="verified-address">{email}</p>
          <label>
            真实姓名
            <input
              ref={field}
              key="real"
              name="realName"
              readOnly={busy}
              aria-describedby="real-name-help"
              autoComplete="name"
              maxLength={64}
              required
            />
          </label>
          <p className="muted field-hint" id="real-name-help">
            真实姓名对成员可见，仅组织管理员可更正。
          </p>
          <label>
            显示名 <small>选填</small>
            <input
              name="displayName"
              readOnly={busy}
              aria-describedby="display-name-help"
              maxLength={64}
              autoComplete="nickname"
            />
          </label>
          <p className="muted field-hint" id="display-name-help">
            发帖和回复时，留空则显示真实姓名。
          </p>
        </>
      ) : sent ? (
        <>
          <p className="code-destination">
            <span>{email}</span>
            请查收 6 位验证码，10 分钟内有效。
          </p>
          <label>
            邮箱验证码
            <input
              ref={field}
              key="code"
              readOnly={busy}
              autoComplete="one-time-code"
              name="code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
            />
          </label>
        </>
      ) : (
        <>
          {invited && <p>验证邮箱后可查看组织名称。</p>}
          <label>
            工作或常用邮箱
            <input
              ref={field}
              key="email"
              readOnly={busy}
              type="email"
              autoComplete="email"
              placeholder="name@example.org"
              required
              value={email}
              onChange={(e) => change(e.target.value)}
            />
          </label>
        </>
      )}
    </>
  );
}

function Hint({ sent, invited }: { sent: boolean; invited: boolean }) {
  return (
    <p className="muted">
      {sent
        ? "没收到？请核对邮箱、检查垃圾邮件，或稍后重发。"
        : invited
          ? "如收到邀请邮件，请用收件邮箱。"
          : "无法使用原邮箱？请联系组织管理员。"}
    </p>
  );
}
