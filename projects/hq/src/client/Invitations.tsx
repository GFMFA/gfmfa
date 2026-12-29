import { useState } from "react";
import { call, useLoad, useTask } from "./api.ts";
import { Confirm, ErrorText } from "./Controls.tsx";

export function Invitations({ names }: { names: Map<string, string> }) {
  const list = useLoad("invitations", {});
  const task = useTask();
  const [operation, next] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  return (
    <section className="stack">
      <h3>邀请成员</h3>
      <form
        className="stack short"
        onChange={() => next(crypto.randomUUID())}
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
            setCopied(false);
            setLink(result.link);
            list.reload();
          });
        }}
      >
        <label>
          指定邮箱 <small>选填，填写后将向此邮箱发送邀请，仅限本人使用</small>
          <input type="email" name="email" autoComplete="off" />
        </label>
        <details>
          <summary>设置名额、有效期和备注</summary>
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
      {link && (
        <div className="row wrap">
          <label className="grow">
            邀请链接
            <input readOnly value={link} onFocus={(event) => event.target.select()} />
          </label>
          <button
            type="button"
            className="cap"
            onClick={() =>
              task.run(async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              })
            }
          >
            {copied ? "已复制" : "复制链接"}
          </button>
        </div>
      )}
      <ErrorText message={list.error} retry={list.reload} />
      {list.data?.map((item) => (
        <div key={item.id} className="list-row row wrap">
          <div className="grow">
            <strong>{item.email || item.note || "邀请链接"}</strong>
            {item.email && item.note && <p>{item.note}</p>}
            {item.redeemed.length > 0 && (
              <p>加入成员　{item.redeemed.map((id) => names.get(id)).join("、")}</p>
            )}
            <small>{names.get(item.issuer)} 签发</small>
            <p className="muted">
              已加入 {item.redeemed.length} / {item.uses} ·{" "}
              {new Date(item.expires).toLocaleString("zh-CN")} 到期
            </p>
          </div>
          {item.state === "valid" ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setLink(`${location.origin}/join/${item.id}`);
                  setCopied(false);
                }}
              >
                查看链接
              </button>
              <button className="link" type="button" onClick={() => setPending(item.id)}>
                撤销邀请
              </button>
            </>
          ) : (
            <span className="muted">
              {item.state === "revoked"
                ? "已撤销"
                : item.state === "expired"
                  ? "已过期"
                  : "名额已用完"}
            </span>
          )}
        </div>
      ))}
      {pending && (
        <Confirm
          title="撤销邀请？"
          confirm="确认撤销"
          close={() => setPending("")}
          accept={async () => {
            await call("revoke", { id: pending });
            setLink("");
            list.reload();
          }}
        >
          <p>此链接将立即失效。已经加入的成员不受影响。</p>
        </Confirm>
      )}
    </section>
  );
}
