import { useLayoutEffect, useRef, useState } from "react";
import type { Calls } from "../http.ts";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, ErrorText, Loading } from "./Controls.tsx";
import { memberLabel } from "./Picker.tsx";
import { historicalName } from "./Profiles.tsx";
import { useReturnScroll } from "./session.ts";
import { formatDate } from "./ui.tsx";

type Invitation = Calls["invitations"]["output"][number];

function InvitationLink({ id }: { id: string }) {
  const link = `${location.origin}/join/${id}`;
  const [copied, setCopied] = useState(false);
  const task = useTask();
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    line.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div className="row wrap invitation-copy" ref={line}>
      <label className="grow">
        邀请链接
        <input readOnly value={link} onFocus={(event) => event.target.select()} />
      </label>
      <button
        type="button"
        className="cap"
        disabled={task.busy}
        onClick={() =>
          task.run(async () => {
            await navigator.clipboard.writeText(link);
            setCopied(true);
          })
        }
      >
        {copied ? "已复制" : "复制链接"}
      </button>
      <ErrorText message={task.error && "无法自动复制，请选中邀请链接后手动复制。"} />
    </div>
  );
}

export function Invitations() {
  const [limits, setLimits] = useState("1 人，24 小时");
  const list = useLoad("invitations", {});
  const people = useLoad("roster", {});
  const names = new Map(
    people.data?.map((person) => [person.id, historicalName(memberLabel(person), person.active)]),
  );
  useReturnScroll(!!list.data && !!people.data);
  const task = useTask();
  const [operation, next] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState("");
  const [shown, show] = useState("");
  const [revoked, setRevoked] = useState("");
  const receipt = useRef<HTMLOutputElement>(null);
  const revokedState = revoked ? list.data?.find((item) => item.id === revoked)?.state : undefined;
  useLayoutEffect(() => {
    if (!revoked || !revokedState || !receipt.current) return;
    receipt.current.focus();
    receipt.current.scrollIntoView({ block: "center" });
  }, [revoked, revokedState]);
  const rows = list.data?.filter((item) => item.state === "valid" || item.id === revoked);
  const active = rows?.filter((item) => item.id !== revoked);
  const chosen = active?.find((item) => item.id === pending);
  const history = list.data?.filter((item) => item.state !== "valid" && item.id !== revoked);
  function record(item: Invitation) {
    const issuer = names.get(item.issuer);
    return (
      <div className="invitation-info">
        <div className="row wrap member-name">
          <strong>{item.email || item.note || "邀请链接"}</strong>
          {issuer && <small>{issuer} 签发</small>}
        </div>
        {item.email && item.note && <p>{item.note}</p>}
        {!!item.redeemed.length && people.data && (
          <p>已加入　{item.redeemed.map((id) => names.get(id)).join("、")}</p>
        )}
        <div className="row wrap invitation-meta">
          <small>
            已用 {item.redeemed.length} / {item.uses} 个名额
          </small>
          <small>
            <time className="time">{formatDate(item.expires)}</time> 到期
          </small>
        </div>
      </div>
    );
  }
  return (
    <section className="stack invitations">
      <form
        className="stack short invite-form"
        onChange={(event) => {
          const fields = new FormData(event.currentTarget);
          setLimits(`${fields.get("uses") || "—"} 人，${fields.get("hours") || "—"} 小时`);
          show("");
          setRevoked("");
          next(crypto.randomUUID());
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          task.run(async () => {
            const result = await call("invite", {
              operation,
              email: String(fields.get("email") || "") || undefined,
              hours: Number(fields.get("hours")),
              uses: Number(fields.get("uses")),
              note: String(fields.get("note") ?? ""),
            });
            next(crypto.randomUUID());
            setRevoked("");
            show(result.id);
            list.reload();
          });
        }}
      >
        <label>
          指定邮箱 <small>选填</small>
          <input
            type="email"
            name="email"
            autoComplete="off"
            aria-describedby="invite-help"
            disabled={task.busy}
          />
        </label>
        <p id="invite-help" className="muted">
          留空即可分享链接。填写后，邀请将发至该邮箱，仅限收件人使用。
        </p>
        <details
          onInvalidCapture={(event) => {
            event.currentTarget.open = true;
          }}
        >
          <summary>
            名额、有效期和备注 <small>{limits}</small>
          </summary>
          <div className="row wrap">
            <label>
              名额
              <input name="uses" type="number" defaultValue="1" min="1" max="100" required />
            </label>
            <label>
              有效期（小时）
              <input name="hours" type="number" defaultValue="24" min="1" max="24" required />
            </label>
          </div>
          <label>
            备注 <small>仅组织管理员可见</small>
            <input name="note" maxLength={140} />
          </label>
        </details>
        <div>
          <button type="submit" className="primary" disabled={task.busy}>
            生成邀请链接
          </button>
        </div>
        <ErrorText message={task.error} />
      </form>
      <ErrorText message={people.error} retry={people.reload} />
      {!list.data && !list.error && <Loading />}
      <ErrorText message={list.error} retry={list.reload} />
      <section className="active-invites">
        {active && (
          <h3>
            邀请记录 <small>{active.length} 条有效</small>
          </h3>
        )}
        {!rows?.length && list.data && (
          <p className="empty">没有有效邀请。可在上方生成邀请链接。</p>
        )}
        {rows?.map((item) =>
          item.id === revoked ? (
            <div key={item.id} className="list-row invitation-row">
              {record(item)}
              <output ref={receipt} tabIndex={-1}>
                已撤销
              </output>
            </div>
          ) : (
            <div key={item.id} className="list-row">
              <div className="invitation-row">
                {record(item)}
                <div className="row invitation-actions">
                  <button
                    type="button"
                    aria-expanded={shown === item.id}
                    onClick={() => {
                      show(shown === item.id ? "" : item.id);
                      setRevoked("");
                    }}
                  >
                    {shown === item.id ? "收起链接" : "查看链接"}
                  </button>
                  <button className="link" type="button" onClick={() => setPending(item.id)}>
                    撤销邀请
                  </button>
                </div>
              </div>
              {shown === item.id && <InvitationLink id={item.id} />}
            </div>
          ),
        )}
      </section>
      {!!history?.length && (
        <details>
          <summary>已失效的邀请（{history.length}）</summary>
          {history.map((item) => (
            <div key={item.id} className="list-row invitation-row">
              {record(item)}
              <span className="muted">
                {item.state === "revoked"
                  ? "邀请已撤销"
                  : item.state === "expired"
                    ? "已过期"
                    : "名额已用完"}
              </span>
            </div>
          ))}
        </details>
      )}
      {chosen && (
        <Confirm
          title="撤销邀请"
          confirm="确认撤销"
          close={() => setPending("")}
          accept={async () => {
            await call("revoke", { id: chosen.id });
            setRevoked(chosen.id);
            show("");
            list.reload();
          }}
        >
          <div className="decision-subject">{record(chosen)}</div>
          <p>此链接将立即失效。已经加入的成员不受影响。</p>
        </Confirm>
      )}
    </section>
  );
}
