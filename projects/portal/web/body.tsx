import { createContext, type ReactNode, useContext } from "react";
import Markdown from "react-markdown";
import { nativeMentions } from "../src/codec.ts";
import type { FolderItem } from "./files.tsx";
import { Media } from "./media.tsx";
import type { Directory } from "./shared.tsx";
import type { ContributionItem } from "./threads.tsx";

type BodyMediaContext = {
  path: string;
  contributionId: string;
  writableFolders: FolderItem[];
  attachments: Map<string, number>;
};

const BodyContext = createContext<BodyMediaContext | null>(null);

function renderMediaLink(ctx: BodyMediaContext | null, src: string, name: string) {
  if (!ctx) return null;
  const prefix = `${location.origin}/assets/`;
  if (src.startsWith(prefix)) {
    const assetId = src.slice(prefix.length).split(/[?#]/, 1)[0];
    return <Media src={src} name={name} assetId={assetId} writableFolders={ctx.writableFolders} />;
  }
  if (src.startsWith("https://github.com/user-attachments/")) {
    if (!ctx.attachments.has(src)) ctx.attachments.set(src, ctx.attachments.size);
    return (
      <Media
        src={`/attachments${ctx.path}/${ctx.contributionId}/${ctx.attachments.get(src)}`}
        name={name}
      />
    );
  }
  return null;
}

// Keep Markdown element renderers module-scoped so thread UI state changes do not remount <Media>.
function MarkdownImg({ src, alt }: { src?: string; alt?: string }) {
  const ctx = useContext(BodyContext);
  if (typeof src !== "string") return null;
  return renderMediaLink(ctx, src, alt ?? "") ?? <a href={src}>{alt}</a>;
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const ctx = useContext(BodyContext);
  return (
    renderMediaLink(ctx, href ?? "", String(children)) ?? (
      <a href={href} rel="noreferrer">
        {children}
      </a>
    )
  );
}

const markdownComponents = { img: MarkdownImg, a: MarkdownLink };

export function Body({
  contribution,
  path,
  people,
  writableFolders,
}: {
  contribution: ContributionItem;
  path: string;
  people: Directory;
  writableFolders: FolderItem[];
}) {
  const attachments = new Map<string, number>();
  const { body } = nativeMentions(contribution.body, people.members);
  return (
    <div className="prose">
      <BodyContext.Provider
        value={{ path, contributionId: contribution.id, writableFolders, attachments }}
      >
        <Markdown components={markdownComponents}>{body}</Markdown>
      </BodyContext.Provider>
    </div>
  );
}
