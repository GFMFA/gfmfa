import { useRef, useState } from "react";
import { call, useLoad } from "./api.ts";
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
  request?: Input;
  error?: string;
}
interface Props {
  space: string;
  parent?: string;
  reload: () => void;
}

export function DriveUploads({ space, parent, reload }: Props) {
  const pending = useLoad("pending", { space });
  const [local, set] = useState<Step[]>([]);
  const [active, working] = useState("");
  const busy = !!active;
  const [confirm, ask] = useState("");
  const [closed, close] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const items: Step[] = [
    ...local,
    ...(pending.data ?? [])
      .map((row) => ({ ...row, file: undefined }))
      .filter((row) => !local.some((s) => s.id === row.id)),
  ].filter((row) => !closed.includes(row.id));
  const batches = Map.groupBy(items, (row) => row.batch);
  function update(step: Step) {
    set((rows) => [...rows.filter((row) => row.id !== step.id), step]);
  }
  const done = (id: string) => {
    close((previous) => [...previous, id]);
    set((rows) => rows.filter((row) => row.id !== id));
    reload();
  };

  async function upload(
    step: Step,
    file: File,
    mode: "begin" | "prepare" | "continue" | "register",
  ) {
    let current = { ...step, error: "" };
    update(current);
    try {
      const request = step.request ?? {
        space,
        kind: "file",
        parent: step.parent,
        name: file.name,
        id: step.id,
        batch: step.batch,
        bytes: file.size,
        sha256: await hash(file),
      };
      const progress =
        mode === "continue" && step.progress
          ? step.progress
          : await call(mode === "begin" || mode === "register" ? "begin" : "resume", request);
      current = { ...current, file, request, offset: progress.offset, progress };
      update(current);
      if (mode === "register" && !progress.complete) return current;
      if (mode === "prepare" && !progress.complete) return;
      await relay(file, progress, (offset) => update({ ...current, offset }));
      done(step.id);
    } catch (e) {
      update({ ...current, error: (e as Error).message });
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
    return (
      <div key={row.id}>
        <div className="row wrap">
          <span className="grow">{row.name}</span>
          <small>{Math.floor((100 * row.offset) / row.bytes)}%</small>
          {!busy && row.file ? (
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
          {!busy && !row.file && (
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
        <progress aria-label={row.name} max={row.bytes} value={row.offset} />
        <ErrorText message={row.error} />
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
