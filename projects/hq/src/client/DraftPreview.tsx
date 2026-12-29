import { useContext, useState } from "react";
import type { Block } from "../content.ts";
import type { Asset } from "../handles.ts";
import type { Entry } from "../records.ts";
import type { useAttachments } from "./Attachments.tsx";
import { Blocks } from "./Blocks.tsx";
import { Dialog, ErrorText } from "./Controls.tsx";
import { type useDraft, useReturnToWriting } from "./draft.ts";
import { tokens } from "./editor.ts";
import { DraftLabels, ReadContext } from "./Inline.tsx";
import { Avatar, historicalName } from "./Profiles.tsx";
import type { ResolvedLinks } from "./References.tsx";
import { CurrentMember, type Summary } from "./scope.ts";

function collectPreviewState(draft: ReturnType<typeof useDraft>) {
  const labels = new Map<string, string>();
  for (const view of draft.views.current.values())
    for (const { item, label } of tokens(view))
      labels.set(item.kind === "mention" ? item.member : item.entry, label);
  // Only the local image renderer receives these staged attachments.
  const assets: Record<string, Asset> = {};
  for (const file of draft.uploads) {
    if (!file.handle) continue;
    assets[file.handle] = {
      id: file.handle,
      name: file.name,
      bytes: file.bytes,
      mime: file.mime ?? (file.image ? "image/*" : "application/octet-stream"),
    };
  }
  return { labels, assets };
}

function ReplyRelation({ id, fallback }: { id: string; fallback?: Entry }) {
  const reading = useContext(ReadContext);
  const target = reading?.targets[id] ?? fallback;
  if (!target)
    return (
      <div className="relation">
        <span className="reply-target-preview">回复 此内容不可用</span>
      </div>
    );
  const author = reading?.bylines[target.author];
  const label = author ? `${historicalName(author.name, author.active)} · ` : "";
  return (
    <div className="relation">
      <span className="reply-target-preview">
        回复 {label}#{target.seq}
      </span>
    </div>
  );
}

export function DraftPreview({
  draft,
  disabled,
  picture,
  space,
  links,
  post,
  edit,
  replyTo,
}: {
  draft: ReturnType<typeof useDraft>;
  disabled: boolean;
  picture: ReturnType<typeof useAttachments>["picture"];
  space: Summary;
  links?: ResolvedLinks;
  post?: string;
  edit?: Entry;
  replyTo?: Entry;
}) {
  const member = useContext(CurrentMember);
  const [blocks, show] = useState<Block[]>();
  const [error, fail] = useState("");
  function open() {
    try {
      show(draft.blocks());
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }
  useReturnToWriting(draft.editor, !!blocks);
  function close() {
    show(undefined);
  }
  if (!blocks)
    return (
      <>
        <ErrorText message={error} />
        <button type="button" className="check-draft" disabled={disabled} onClick={open}>
          预览
        </button>
      </>
    );
  const { labels, assets } = collectPreviewState(draft);
  const authorName = member ? member.displayName || member.realName : "";
  const isOpening = !post || edit?.seq === 1;
  const sequence = edit ? `#${edit.seq}` : !post ? "#1" : "预览";
  const replyTarget = replyTo?.id ?? edit?.replyTo;
  return (
    <Dialog title="预览" dismissOnOutside close={close}>
      <div className="draft-reading">
        <div className="draft-preview-bar row wrap">
          <span className="draft-preview-title">
            <strong>预览</strong>
            <span aria-hidden="true">·</span>
            <span>{space.name}</span>
          </span>
          <small className="end">{space.private ? "仅空间成员可见" : "全员可见"}</small>
        </div>
        {isOpening && draft.title && <h1>{draft.title}</h1>}
        <div className={isOpening ? "draft-entry opening" : "draft-entry reply"}>
          {member && (
            <header className="row meta">
              <div className="row signature wrap">
                <span className="row byline draft-byline">
                  <Avatar id={member.avatar} name={authorName} />
                  <strong>{authorName}</strong>
                </span>
                <span className="cap sequence">{sequence}</span>
              </div>
            </header>
          )}
          {replyTarget && <ReplyRelation id={replyTarget} fallback={replyTo} />}
          <DraftLabels.Provider value={labels}>
            <Blocks
              blocks={blocks}
              space={space}
              links={links ?? {}}
              assets={assets}
              draftPicture={(id) => {
                const file = draft.uploads.find((item) => item.id === id);
                return file ? picture(file) : null;
              }}
            />
          </DraftLabels.Provider>
        </div>
        <div className="row draft-preview-footer">
          <button type="button" className="end draft-preview-close" onClick={close}>
            继续编辑
          </button>
        </div>
      </div>
    </Dialog>
  );
}
