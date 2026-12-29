import type { Node as EditorDocument } from "prosemirror-model";
import { Selection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Prose, Reference } from "../content.ts";
import type { Asset } from "../handles.ts";
import type { Calls } from "../http.ts";
import { prose, reference, sourceParagraphs } from "../projections.ts";
import type { DriveItem, Entry } from "../records.ts";
import { attached, type DraftFile, existingFiles, type Part } from "./Attachments.tsx";
import { HttpError } from "./api.ts";
import {
  activeStyles,
  blankParagraph,
  copyText,
  type EditorStyles,
  readEditor,
  splitAtCaret,
} from "./editor.ts";
import { driveHref } from "./media.tsx";
import { canSave, deviceStorage, forgetPost } from "./session.ts";
import type { Summary } from "./ui.tsx";

export type ResolvedLinks = Record<string, DriveItem>;
export type LinkResolver = (
  destination?: Calls["links"]["input"]["destination"],
) => Promise<ResolvedLinks | undefined>;

export function pointer(item: DriveItem): Reference {
  return {
    id: crypto.randomUUID(),
    type: "reference",
    schemaVersion: 1,
    data: { kind: item.kind, target: item.id },
  };
}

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
    // A dedicated source paragraph belongs to its photos. Retain its position
    // without keeping a second editable copy of links the author may remove.
    draft.parts = draft.parts.map((part) => {
      if ("sourceGroup" in part) sources.add(part.id);
      return sources.has(part.id) ? { id: part.id, sourceGroup: true } : part;
    });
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
      lines.push(item ? `${item.name} ${location.origin}${driveHref(item)}` : "此内容不可用");
    }
  }
  return lines.filter((row) => row.trim()).join("\n");
}

// The native dialog restores focus to its trigger on close. Put the caret
// back after that cleanup and before the next keystroke.
export function useReturnToWriting(editor: RefObject<EditorView | null>, open: boolean) {
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) editor.current?.focus();
    wasOpen.current = open;
  }, [editor, open]);
}

export type DraftState = ReturnType<typeof useDraft>;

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
  const [discard, remember] = useState<{ part: Part; before?: string; upload?: DraftFile }>();
  const [written, count] = useState(0);
  const countPassages = useCallback(() => {
    count([...views.current.values()].filter((view) => !blankParagraph(view.state.doc)).length);
  }, []);

  // Keep resolved labels in memory across a split. Only stable identifiers belong in storage.
  const continuation = useRef<{ id: string; doc?: EditorDocument } | null>(null);
  const [styles, setStyles] = useState<EditorStyles>({
    block: "paragraph",
    marks: [],
    hasTargets: false,
  });
  const syncStyles = useCallback((view: EditorView) => {
    const next = activeStyles(view);
    setStyles((prev) =>
      prev.block === next.block &&
      prev.hasTargets === next.hasTargets &&
      prev.marks.length === next.marks.length &&
      prev.marks.every((name, i) => name === next.marks[i])
        ? prev
        : next,
    );
  }, []);
  const passages = useMemo(
    () => ({
      changed: () => {
        countPassages();
        write.current();
      },
      selection(view: EditorView) {
        if (view === editor.current) syncStyles(view);
      },
      attach(id: string, view: EditorView) {
        views.current.set(id, view);
        editor.current = view;
        return () => views.current.delete(id);
      },
      at: (id: string) => views.current.get(id),
      initial: (id: string) =>
        continuation.current?.id === id ? continuation.current.doc : undefined,
      focus(id: string) {
        editor.current = views.current.get(id) ?? null;
        if (editor.current) syncStyles(editor.current);
      },
    }),
    [countPassages, syncStyles],
  );
  const removed = useRef(false);
  const active = useRef(true);
  function change(next: Part[]) {
    draft.parts = next;
    setParts(next);
    write.current();
  }
  useLayoutEffect(() => {
    countPassages();
    if (!editor.current || editor.current.isDestroyed) {
      const last = parts.findLast((part) => views.current.has(part.id));
      editor.current = last ? (views.current.get(last.id) ?? null) : null;
    }
    if (!continuation.current) return;
    const view = views.current.get(continuation.current.id);
    if (!view) return;
    continuation.current = null;
    editor.current = view;
    view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)).scrollIntoView());
    view.focus();
  }, [parts, countPassages]);

  function append(incoming: Part[]) {
    const ordered = draft.parts.slice();
    const view = editor.current;
    const index = ordered.findIndex((part) => view && views.current.get(part.id) === view);
    if (!view || index === -1) return;
    const split = splitAtCaret(view);
    const at = split === "before" ? index : index + 1;
    const next = ordered[at];
    const rest =
      typeof split !== "string"
        ? { ...empty(), data: split.data }
        : next && text(next) && !sources.has(next.id)
          ? next
          : empty();
    continuation.current = { id: rest.id, doc: typeof split === "string" ? undefined : split.doc };
    ordered.splice(at, 0, ...incoming, ...(rest === next ? [] : [rest]));
    change(ordered);
  }

  function sequence() {
    return current(draft.parts, views.current).filter(
      (part) => !sources.has(part.id) && !blank(part),
    );
  }

  function reorder(ids: string[]) {
    const next = current(draft.parts, views.current);
    const byId = new Map(next.map((part) => [part.id, part]));
    const arranged = ids.flatMap((id) => byId.get(id) ?? []);
    const tail = arranged.at(-1);
    if (!tail || !text(tail)) arranged.push(empty());
    remember(undefined);
    change([...arranged, ...next.filter((part) => sources.has(part.id))]);
  }

  function forget() {
    removed.current = true;
    deviceStorage(() => localStorage.removeItem(key));
  }

  useLayoutEffect(() => {
    active.current = true;
    let timeout: number | undefined;
    const flush = () => {
      window.clearTimeout(timeout);
      if (!canSave(space.id, post) || removed.current || timeout === undefined) return;
      timeout = undefined;
      draft.parts = current(draft.parts, views.current);
      for (const [id, view] of views.current) {
        if (editor.current === view) draft.caret = { id, position: view.state.selection.head };
      }
      const save = (value: Draft) =>
        deviceStorage(() => {
          localStorage.setItem(key, JSON.stringify(value));
          return true;
        });
      const saved =
        save(draft) ||
        (draft.uploads.some((file) => file.preview) &&
          save({
            ...draft,
            uploads: draft.uploads.map((file) => ({ ...file, preview: undefined })),
          }));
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
      active.current = false;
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
  function remove(id: string) {
    const at = draft.parts.findIndex((part) => part.id === id);
    if (at < 0) return;
    const upload = draft.uploads.find((row) => row.id === id);
    remember({ part: draft.parts[at], before: draft.parts[at + 1]?.id, upload });
    if (upload) updateFiles(draft.uploads.filter((file) => file !== upload));
    change(draft.parts.filter((part) => part.id !== id));
  }
  function restore() {
    if (!discard) return;
    const { part, before, upload } = discard;
    if (upload) {
      draft.uploads = [...draft.uploads, upload];
      update(draft.uploads);
    }
    const next = draft.parts.slice();
    const index = next.findIndex((item) => item.id === before);
    next.splice(index < 0 ? next.length : index, 0, part);
    change(next);
    remember(undefined);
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
  async function copy(resolve: LinkResolver) {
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
    active,
    editor,
    passages,
    written,
    sequence,
    reorder,
    styles,
    title,
    rename,
    saveError,
    uploads,
    updateFiles,
    append,
    blocks,
    forget,
    visible: parts.filter((part) => !sources.has(part.id)),
    remove,
    discard,
    restore,
    copy,
  };
}
