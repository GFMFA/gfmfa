import { type SubmitEvent, useLayoutEffect, useRef, useState } from "react";
import type { Start } from "../index.ts";
import { call } from "./api.ts";

const invalid = {
  expired: "邀请已过期",
  revoked: "邀请已撤销",
  exhausted: "邀请名额已用完",
  unavailable: "此邀请不可用",
};

export function Admission({ start }: { start: Start }) {
  const invite = start.invitation;
  const status = invite && invite.state !== "valid" ? invalid[invite.state] : null;
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [verified, setVerified] = useState<{ proof: string; name: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [seconds, setSeconds] = useState(0);
  useLayoutEffect(() => {
    if (verified || sent || error) field.current?.select();
  }, [sent, error, verified]);
  useLayoutEffect(() => {
    if (!seconds) return;
    const id = window.setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  async function verify(code: string) {
    const result = await call("verifyCode", { email, code, invitation: invite?.id });
    if (!result.proof) return false;
    setVerified({ proof: result.proof, name: result.name });
    return true;
  }
  async function send() {
    await call("requestCode", { email, invitation: invite?.id });
    setSeconds(60);
    setSent(true);
  }
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    setBusy(true);
    setError("");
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
      setError((failure as Error).message);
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
            <strong className="monogram" aria-hidden="true">
              H
            </strong>
            <h1>{title}</h1>
            {!verified && <span className="end muted">{invite ? "私密邀请" : start.name}</span>}
          </header>
          {status ? (
            <p>{status}，请联系组织管理员重新邀请。</p>
          ) : (
            <>
              <Fields
                field={field}
                joining={!!verified}
                sent={sent}
                invited={!!invite}
                email={email}
                change={setEmail}
              />
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <button type="submit" className="primary" aria-busy={busy} disabled={busy}>
                {verified ? "完成加入" : sent ? "验证邮箱" : "获取验证码"}
              </button>
              {sent && (
                <div className="row">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setSent(false);
                      setVerified(undefined);
                      setError("");
                    }}
                  >
                    更换邮箱
                  </button>
                  {!verified && (
                    <button
                      type="button"
                      className="end"
                      disabled={busy || seconds > 0}
                      onClick={async () => {
                        setBusy(true);
                        setError("");
                        try {
                          await send();
                          field.current?.select();
                        } catch (e) {
                          setError((e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {seconds ? `${seconds} 秒后可重发` : "重新获取验证码"}
                    </button>
                  )}
                </div>
              )}
              {!verified && <Hint sent={sent} invited={!!invite} />}
            </>
          )}
        </form>
      </div>
    </main>
  );
}

function Fields({
  field,
  joining,
  sent,
  invited,
  email,
  change,
}: {
  field: React.RefObject<HTMLInputElement | null>;
  joining: boolean;
  sent: boolean;
  invited: boolean;
  email: string;
  change: (email: string) => void;
}) {
  return (
    <>
      {" "}
      {joining ? (
        <>
          <label>
            真实姓名
            <input
              ref={field}
              key="real"
              name="realName"
              autoComplete="name"
              maxLength={64}
              required
            />
          </label>
          <label>
            显示名 <small>选填</small>
            <input name="displayName" maxLength={64} autoComplete="nickname" />
          </label>
        </>
      ) : sent ? (
        <>
          <p>请查收发往 {email} 的验证码。</p>
          <label>
            邮箱验证码
            <input
              ref={field}
              key="code"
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
          {invited && <p>验证邮箱后即可查看所属组织并完成加入。</p>}
          <label>
            工作或常用邮箱
            <input
              ref={field}
              key="email"
              type="email"
              autoComplete="email"
              placeholder="请输入你的工作或常用邮箱"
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
        ? "没收到？请核对邮箱，检查垃圾邮件，或稍后重新获取。"
        : invited
          ? "如果你收到了邀请邮件，请使用收件邮箱。"
          : "无法使用原邮箱？请联系组织管理员。"}
    </p>
  );
}
