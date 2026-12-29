import { Selection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Prose } from "../content.ts";
import type { Asset } from "../handles.ts";
import { prose, reference, sourceParagraphs } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { attached, type DraftFile, existingFiles, type Part } from "./Attachments.tsx";
import { HttpError } from "./api.ts";
import { copyText, readEditor } from "./editor.ts";
import { pointer, type ResolvedLinks, type useDriveLinks } from "./References.tsx";
import { type Summary, spacePath } from "./scope.ts";
import { canSave, deviceStorage, forgetPost } from "./session.ts";

export interface Destination {
  space: Summary;
  me: string;
  post?: string;
  replyTo?: Entry;
  edit?: Entry;
  assets?: Record<string, Asset>;
  shared?: DriveItem;
}

export function text(part: Part): part is Prose {
  return "type" in part && prose(part);
}
function blank(part: Part) {
  return (
    text(part) &&
    part.data.length === 1 &&
    part.data[0].kind === "paragraph" &&
    !part.data[0].content.length
  );
}
function empty(): Prose {
  return {
    id: crypto.randomUUID(),
    type: "prose",
    schemaVersion: 1,
    data: [{ kind: "paragraph", content: [] }],
  };
}

interface Draft {
  operation: string;
  sourceGroup: string;
  title: string;
  version?: number;
  parts: Part[];
  uploads: DraftFile[];
  caret?: { id: string; position: number };
  block?: Prose;
}

function useInitialDraft({ me, space, post, shared, edit, replyTo, assets = {} }: Destination) {
  const key = [
    "draft",
    me,
    space.id,
    space.accessSince,
    post ?? "new",
    shared ? `share:${shared.id}` : edit ? `edit:${edit.id}` : (replyTo?.id ?? ""),
  ].join(":");
  const [state] = useState(() => {
    const saved: Draft | null = JSON.parse(
      deviceStorage(() => localStorage.getItem(key)) ?? "null",
    );
    const draft: Draft = saved ?? {
      operation: crypto.randomUUID(),
      sourceGroup: crypto.randomUUID(),
      title: edit?.title ?? "",
      version: edit?.version,
      parts: edit?.blocks.slice() ?? [],
      uploads: edit ? existingFiles(edit.blocks, assets) : [],
    };
    draft.parts ??= [];
    draft.uploads ??= [];
    // Older local drafts kept a single editable paragraph and new uploads outside the sequence.
    if (draft.block) {
      const body = draft.block;
      const index = draft.parts.findIndex((p) => p.id === body.id);
      if (index < 0) draft.parts.unshift(body);
      else draft.parts[index] = body;
      delete draft.block;
    }
    if (
      shared &&
      !draft.parts.some((p) => "type" in p && reference(p) && p.data.target === shared.id)
    )
      draft.parts.unshift(pointer(shared));
    const ids = new Set(draft.parts.map((p) => p.id));
    for (const { id } of draft.uploads) if (!ids.has(id)) draft.parts.push({ id, upload: true });
    const sources = new Set(
      sourceParagraphs(
        draft.parts.filter((p) => "type" in p),
        assets,
      ).map((p) => p.id),
    );
    const tail = draft.parts.findLast((p) => !sources.has(p.id));
    if (!tail || !text(tail)) draft.parts.push(empty());
    return { draft, sources };
  });
  return { key, ...state };
}

function current(parts: Part[], views: Map<string, EditorView>) {
  return parts.map((part) => {
    const view = views.get(part.id);
    return view ? readEditor(view, part.id) : part;
  });
}

function copyDraft(
  title: string,
  parts: Part[],
  views: Map<string, EditorView>,
  uploads: DraftFile[],
  links?: ResolvedLinks,
) {
  const lines = [title];
  for (const part of parts) {
    const view = views.get(part.id);
    const file = uploads.find((row) => row.id === part.id);
    if (view) lines.push(copyText(view));
    else if (file) lines.push(file.name, file.caption, file.source);
    else if ("type" in part && reference(part)) {
      const item = links?.[part.data.target];
      if (item) {
        const target = item.kind === "folder" ? "folder" : "item";
        lines.push(
          `${item.name} ${location.origin}${spacePath(item.space)}?tab=drive&${target}=${item.id}`,
        );
      } else lines.push("此内容不可用");
    }
  }
  return lines.filter((row) => row.trim()).join("\n");
}

export function useDraft(destination: Destination) {
  const { space, post, assets = {} } = destination;
  const { draft, key, sources } = useInitialDraft(destination);
  const views = useRef(new Map<string, EditorView>());
  const editor = useRef<EditorView | null>(null);
  const [parts, setParts] = useState(draft.parts);
  const [uploads, update] = useState(draft.uploads);
  const [title, setTitle] = useState(draft.title);
  const [saveError, setSaveError] = useState("");
  const write = useRef<() => void>(() => {});
  const passages = useMemo(
    () => ({
      changed: () => write.current(),
      attach(id: string, view: EditorView) {
        views.current.set(id, view);
        editor.current = view;
        return () => views.current.delete(id);
      },
      at: (id: string) => views.current.get(id),
      focus(id: string) {
        editor.current = views.current.get(id) ?? null;
      },
    }),
    [],
  );
  const removed = useRef(false);
  function change(next: Part[]) {
    draft.parts = next;
    setParts(next);
    write.current();
  }
  function append(incoming: Part[]) {
    const ordered = current(draft.parts, views.current);
    const last = ordered.at(-1);
    const tail = last && blank(last) ? ordered.pop() : undefined;
    change([...ordered, ...incoming, tail ?? empty()]);
  }

  function forget() {
    removed.current = true;
    deviceStorage(() => localStorage.removeItem(key));
  }

  useLayoutEffect(() => {
    let timeout: number | undefined;
    const flush = () => {
      window.clearTimeout(timeout);
      if (!canSave(space.id, post) || removed.current || timeout === undefined) return;
      timeout = undefined;
      draft.parts = current(draft.parts, views.current);
      for (const [id, view] of views.current) {
        if (editor.current === view) draft.caret = { id, position: view.state.selection.head };
      }
      const saved = deviceStorage(() => {
        localStorage.setItem(key, JSON.stringify(draft));
        return true;
      });
      setSaveError(saved ? "" : "本机无法保存草稿，请先复制正文。");
    };
    const queue = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(flush, 180);
    };
    write.current = queue;
    window.addEventListener("pagehide", flush);
    const saved = draft.caret;
    const resume = saved && views.current.get(saved.id);
    if (saved && resume) {
      const { doc, tr } = resume.state;
      const at = Math.min(doc.content.size, saved.position);
      resume.dispatch(tr.setSelection(Selection.near(doc.resolve(at))));
      editor.current = resume;
    }
    if ((post || resume) && editor.current) {
      editor.current.focus();
      const field = editor.current.dom;
      const form = field.closest("form");
      const height = window.visualViewport?.height ?? window.innerHeight;
      const target = post && form && form.offsetHeight + 32 <= height ? form : field;
      target.scrollIntoView({ block: "nearest" });
    }
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
      // A pending upload may finish after another editor has reopened this draft.
      write.current = () => {};
    };
  }, [post, key, draft, space.id]);

  function updateFiles(rows: DraftFile[]) {
    const known = new Set(draft.uploads.map((file) => file.id));
    const added = rows.filter((row) => !known.has(row.id));
    draft.uploads = rows;
    update(rows);
    if (added.length) append(added.map((row) => ({ id: row.id, upload: true })));
    else write.current();
  }
  function rename(value: string) {
    draft.title = value;
    setTitle(value);
    write.current();
  }
  function blocks() {
    const ordered = current(parts, views.current).filter((part) => !blank(part));
    return attached(uploads, ordered, assets, draft.sourceGroup);
  }
  async function copy(resolve: ReturnType<typeof useDriveLinks>["resolve"]) {
    try {
      const current = await resolve({
        member: destination.me,
        space: space.id,
        accessSince: space.accessSince,
        post,
      });
      if (current && canSave(space.id, post) && !removed.current)
        return copyDraft(title, parts, views.current, uploads, current);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) throw error;
      if (post) forgetPost(post);
      forget();
      location.reload();
    }
  }
  return {
    operation: draft.operation,
    version: draft.version,
    views,
    editor,
    passages,
    title,
    rename,
    saveError,
    uploads,
    updateFiles,
    append,
    blocks,
    forget,
    visible: parts.filter((part) => !sources.has(part.id)),
    remove: (id: string) => change(parts.filter((p) => p.id !== id)),
    copy,
  };
}
