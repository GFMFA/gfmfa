import { useState } from "react";
import type { Block } from "../content.ts";
import type { Asset } from "../handles.ts";
import type { useAttachments } from "./Attachments.tsx";
import { Blocks } from "./Blocks.tsx";
import { Dialog, ErrorText } from "./Controls.tsx";
import { type useDraft, useReturnToWriting } from "./draft.ts";
import { tokens } from "./editor.ts";
import { DraftLabels } from "./Inline.tsx";
import type { ResolvedLinks } from "./References.tsx";
import type { Summary } from "./scope.ts";

export function DraftPreview({
  draft,
  disabled,
  picture,
  space,
  links,
}: {
  draft: ReturnType<typeof useDraft>;
  disabled: boolean;
  picture: ReturnType<typeof useAttachments>["picture"];
  space: Summary;
  links?: ResolvedLinks;
}) {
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
  const labels = new Map<string, string>();
  for (const view of draft.views.current.values())
    for (const { item, label } of tokens(view))
      labels.set(item.kind === "mention" ? item.member : item.entry, label);

  // Only the local image renderer receives these staged attachments.
  const assets: Record<string, Asset> = {};
  for (const file of draft.uploads) {
    if (file.handle)
      assets[file.handle] = {
        id: file.handle,
        name: file.name,
        bytes: file.bytes,
        mime: file.mime ?? (file.image ? "image/*" : "application/octet-stream"),
      };
  }
  return (
    <Dialog title="预览" dismissOnOutside close={close}>
      <div className="draft-reading">
        {draft.title && <h1>{draft.title}</h1>}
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
        <div className="row">
          <button type="button" className="end" onClick={close}>
            继续编辑
          </button>
        </div>
      </div>
    </Dialog>
  );
}
