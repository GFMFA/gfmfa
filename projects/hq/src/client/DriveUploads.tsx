import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call, HttpError, useLoad } from "./api.ts";
import { Confirm, ErrorText } from "./Controls.tsx";
import { hash, type Input, type Progress, relay } from "./upload.ts";

interface Step {
  id: string;
  batch: string;
  name: string;
  bytes: number;
  parent?: string;
  offset: number;
  progress?: Progress;
  file?: File;
  retryHash?: string;
  request?: Input;
  error?: string;
  suggestion?: string;
  restart?: boolean;
  waiting?: boolean;
}
interface Props {
  space: string;
  parent?: string;
  reload: () => void;
}

function showSuffix(input: HTMLInputElement | null) {
  if (input) input.scrollLeft = input.scrollWidth;
}

function uploadHash(step: Step, file: File) {
  if (step.file === file && step.retryHash) return step.retryHash;
  return hash(file);
}

function recovery(cause: unknown, registered: boolean, proposedName?: string) {
  const error = (cause as Error).message;
  if (!(cause instanceof HttpError)) return { error };
  if (cause.status === 400 && proposedName) return { error, suggestion: proposedName };
  if (cause.status !== 409 || !cause.suggestedName) return { error };
  if (!registered)
    return { error: "已有同名文件或文件夹，原件会保留。", suggestion: cause.suggestedName };
  // The registered name is part of the File's resume identity.
  return {
    restart: true,
    error:
      "上传期间出现了同名文件。请先处理本批其他文件，再点“关闭批次”，把本机原文件改名后重新上传。",
  };
}

export function DriveUploads({ space, parent, reload }: Props) {
  const pending = useLoad("pending", { space });
  const [local, set] = useState<Step[]>([]);
  const [active, working] = useState("");
  const busy = !!active;
  const [confirm, ask] = useState("");
  const [closed, close] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnTo = useRef("");
  useLayoutEffect(() => {
    if (busy || !returnTo.current) return;
    const target = document.getElementById(returnTo.current) ?? trigger.current;
    returnTo.current = "";
    if (document.activeElement === document.body) target?.focus({ preventScroll: true });
  }, [busy]);
  const [dirty, refresh] = useState(false);
  const nextRefresh = useRef(0);
  // Show the first success promptly, keep updating during slow batches and flush on completion.
  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(
      () => {
        nextRefresh.current = performance.now() + 600;
        refresh(false);
        reload();
      },
      busy ? Math.max(0, nextRefresh.current - performance.now()) : 0,
    );
    return () => window.clearTimeout(timer);
  }, [busy, dirty, reload]);
  const items: Step[] = [
    ...local,
    ...(pending.data ?? [])
      .map((row) => ({ ...row, file: undefined }))
      .filter((row) => !local.some((s) => s.id === row.id)),
  ].filter((row) => !closed.includes(row.id));
  const batches = Map.groupBy(items, (row) => row.batch);
  function update(step: Step) {
    set((rows) => {
      const index = rows.findIndex((row) => row.id === step.id);
      return index === -1 ? [...rows, step] : rows.with(index, step);
    });
  }
  const done = (id: string) => {
    close((previous) => [...previous, id]);
    set((rows) => rows.filter((row) => row.id !== id));
    refresh(true);
  };

  async function upload(
    step: Step,
    file: File,
    mode: "begin" | "prepare" | "continue" | "register",
  ) {
    let current: Step = { ...step, error: "", suggestion: undefined, waiting: mode === "register" };
    function showProgress() {
      // The whole batch is already visible as waiting before registration starts.
      if (mode !== "register" || current.offset !== step.offset) update(current);
    }
    showProgress();
    if (mode === "prepare" && file.name.trim() !== step.name) {
      update({
        ...current,
        error: `文件名不符。如果上传时改过名，请先将本机原文件改名为“${step.name}”再选择。`,
      });
      return;
    }
    let request = step.request;
    try {
      request ??= {
        space,
        kind: "file",
        parent: step.parent,
        name: mode === "prepare" ? file.name : step.name,
        id: step.id,
        batch: step.batch,
        bytes: file.size,
        sha256: await uploadHash(step, file),
      };
      const progress =
        mode === "continue" && step.progress
          ? step.progress
          : await call(mode === "begin" || mode === "register" ? "begin" : "resume", request);
      current = { ...current, file, request, offset: progress.offset, progress };
      showProgress();
      if (mode === "register" && !progress.complete) return current;
      if (mode === "prepare" && !progress.complete) return;
      await relay(file, progress, (offset) => update({ ...current, offset }));
      done(step.id);
    } catch (cause) {
      const registered = mode === "prepare" || !!current.request;
      // Until registration succeeds the Member can still change the name.
      update({
        ...current,
        retryHash: registered ? undefined : request?.sha256,
        ...recovery(cause, registered, step.suggestion && step.name),
      });
    }
  }

  async function batch(files: File[]) {
    const batch = crypto.randomUUID();
    working(batch);
    const queue = files.map((file) => ({
      id: crypto.randomUUID(),
      parent,
      batch,
      file,
      name: file.name,
      waiting: true,
      bytes: file.size,
      offset: 0,
    }));
    set((rows) => [...rows, ...queue]);
    // A page can disappear as soon as the first File starts sending bytes.
    const waiting = [];
    for (const step of queue) {
      const registered = await upload(step, step.file, "register");
      if (registered) waiting.push(registered);
    }
    for (const step of waiting) {
      if (step.file) await upload(step, step.file, "continue");
    }
    working("");
  }

  async function repeat(step: Step, file: File, mode: "begin" | "prepare" | "continue") {
    working(step.batch);
    await upload(step, file, mode);
    working("");
  }

  function progress(row: Step) {
    const field = `rename-${row.id}`;
    return (
      <div key={row.id}>
        <div className="row wrap">
          <span className="grow">{row.name}</span>
          {row.waiting && !row.error ? (
            <small>等待上传</small>
          ) : row.bytes > 0 && !row.suggestion ? (
            <small>{Math.floor((100 * row.offset) / row.bytes)}%</small>
          ) : null}
          {!busy && !row.restart && row.file && !row.suggestion ? (
            <button
              type="button"
              className="link"
              onClick={() => {
                if (!row.file) return;
                if (row.error && row.request) {
                  void repeat({ ...row, progress: undefined }, row.file, "continue");
                } else void repeat(row, row.file, row.progress ? "continue" : "begin");
              }}
            >
              {row.error ? "重试上传" : "继续上传"}
            </button>
          ) : null}
          {!busy && !row.restart && !row.file && (
            <label>
              重新选择文件
              <input
                type="file"
                aria-label={`重新选择${row.name}`}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void repeat(row, file, "prepare");
                }}
              />
            </label>
          )}
        </div>
        {!row.suggestion && row.bytes > 0 && (
          <progress aria-label={row.name} max={row.bytes} value={row.offset} />
        )}
        <ErrorText message={row.error} />
        {row.suggestion && row.file && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get("name")).trim();
              if (!name || !row.file || busy) return;
              if (event.currentTarget.contains(document.activeElement)) returnTo.current = field;
              void repeat({ ...row, name }, row.file, "begin");
            }}
          >
            <label htmlFor={field}>新文件名</label>
            <div className="row">
              <input
                className="grow"
                ref={showSuffix}
                id={field}
                name="name"
                maxLength={240}
                required
                defaultValue={row.suggestion.length <= 240 ? row.suggestion : ""}
              />
              <button type="submit" disabled={busy} className="link">
                改名上传
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <>
      <input
        hidden
        type="file"
        ref={input}
        multiple
        aria-label="上传文件"
        disabled={busy}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (files.length) void batch(files);
        }}
      />
      <button
        ref={trigger}
        className="primary"
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        上传文件
      </button>
      <ErrorText message={pending.error} retry={pending.reload} />
      {[...batches].map(([batch, rows]) => (
        <fieldset key={batch} className="uploading stack" aria-label={`上传批次，${rows[0].name}`}>
          <div className="row">
            <strong>{active === batch ? "正在上传" : "上传未完成"}</strong>
            {!busy && (
              <button type="button" className="end" onClick={() => ask(batch)}>
                关闭批次
              </button>
            )}
          </div>
          {rows.map(progress)}
          {batch === confirm && (
            <Confirm
              destructive
              title="关闭批次"
              confirm="确认关闭"
              close={() => ask("")}
              accept={async () => {
                await call("closeBatch", { space, batch });
                for (const step of rows) done(step.id);
              }}
            >
              <p>以下文件的上传进度将丢失，已上传的文件会保留。</p>
              <ul>
                {rows.map((row) => (
                  <li key={row.id}>{row.name}</li>
                ))}
              </ul>
            </Confirm>
          )}
        </fieldset>
      ))}
    </>
  );
}
