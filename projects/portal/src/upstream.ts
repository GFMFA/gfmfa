import { parse } from "yaml";
import { type Bindings, deny, now } from "./core.ts";
import { type Form, template } from "./forms.ts";
import { github, graph } from "./github.ts";
export type Kind = "issues" | "discussions";
export type Term = {
  id: string;
  name: string;
  description?: string;
  slug?: string;
  isAnswerable?: boolean;
};
export type Page<T> = {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount: number;
};
export type Post = {
  id: string;
  body: string;
  author: { id?: string; login: string } | null;
  url: string;
  updatedAt: string;
  bodyHTML: string;
  replies?: Page<Post>;
  isAnswer?: boolean;
  reactionGroups?: unknown;
  upvoteCount?: number;
};
export type Root = Post & {
  title: string;
  number: number;
  comments: Page<Post>;
  poll?: {
    question: string;
    options: Page<{ id: string; option: string; totalVoteCount: number }>;
  };
  category?: Term;
  issueType?: Term;
  assignees?: Page<{ id: string; login: string }>;
  labels: Page<Term>;
  state?: string;
};
type Repo = {
  id: string;
  issueTypes: Page<Term>;
  labels: Page<Term>;
  discussionCategories: Page<Term>;
};
export async function repository<T>(
  e: Pick<Bindings, "REPO">,
  token: string,
  fields: string,
  args = "",
  variables: object = {},
) {
  const [owner, name] = e.REPO.split("/");
  const { repository } = await graph<{ repository: T }>(
    token,
    `query($owner:String!,$name:String!${args}){repository(owner:$owner,name:$name){${fields}}}`,
    { owner, name, ...variables },
  );
  if (!repository) deny(502);
  return repository;
}
export function taxonomy(e: Pick<Bindings, "REPO">, token: string) {
  return repository<Repo>(
    e,
    token,
    "id issueTypes(first:100){nodes{id name description}} labels(first:100){nodes{id name description}} discussionCategories(first:100){nodes{id name slug description isAnswerable}}",
  );
}
const directory = "/contents/.github/ISSUE_TEMPLATE";
export async function templateFiles(e: Pick<Bindings, "REPO">, token: string) {
  const base = `/repos/${e.REPO}${directory}`;
  const index = await github(base, token);
  if (index.status === 404) return null;
  if (!index.ok) deny(502);
  const entries = await index.json<{ name: string; type: string }[]>();
  return Promise.all(
    entries
      .filter((f) => f.type === "file" && /^[\w.-]+\.ya?ml$/i.test(f.name))
      .map(async (f) => {
        const r = await github(`${base}/${f.name}`, token, {
          headers: { Accept: "application/vnd.github.raw+json" },
        });
        if (!r.ok) deny(502);
        return { name: f.name, source: await r.text() };
      }),
  );
}
export async function templates(
  e: Bindings,
  token: string,
): Promise<{ forms: Form[]; blank: boolean }> {
  const cached = await e.DB.prepare("SELECT value FROM cache WHERE key='templates' AND expires>?")
    .bind(now())
    .first<string>("value");
  if (cached) return JSON.parse(cached);
  const forms: Form[] = [];
  let blank = true;
  for (const file of (await templateFiles(e, token)) ?? []) {
    if (/^config\.ya?ml$/.test(file.name)) {
      try {
        blank = parse(file.source, { maxAliasCount: 0 })?.blank_issues_enabled !== false;
      } catch {
        return { forms: [], blank: true };
      }
    } else {
      const form = template(file.source);
      if (!form) return { forms: [], blank: true };
      forms.push(form);
    }
  }
  const result = { forms, blank: blank || !forms.length };
  await e.DB.prepare("INSERT OR REPLACE INTO cache VALUES('templates',?,?)")
    .bind(now() + 300, JSON.stringify(result))
    .run();
  return result;
}
const common = "id body updatedAt url author{login ... on User{id}}";
const page = "pageInfo{hasNextPage endCursor} totalCount";
function summary(kind: Kind) {
  return `${common} title number labels(first:100){nodes{id name}} ${kind === "issues" ? "issueType{id name} state assignees(first:100){nodes{id login}}" : "category{id name slug isAnswerable} poll{question options(first:100){nodes{id option totalVoteCount}}} isAnswered upvoteCount"}`;
}
export async function thread(e: Bindings, token: string, kind: Kind, number: number) {
  const field = kind === "issues" ? "issue" : "discussion";
  const post = `${common} bodyHTML reactionGroups{content users{totalCount}}`;
  const comment =
    kind === "issues"
      ? post
      : `${post} isAnswer upvoteCount replies(first:100){${page} nodes{${post} isAnswer upvoteCount}}`;
  const query = `${field}(number:$number){${summary(kind)} bodyHTML reactionGroups{content users{totalCount}} comments(first:50,after:$cursor){${page} nodes{${comment}}}}`;
  let cursor: string | null = null;
  const comments: Post[] = [];
  for (;;) {
    const data: Record<string, Root> = await repository(
      e,
      token,
      query,
      ",$number:Int!,$cursor:String",
      { number, cursor },
    );
    const item: Root = data[field];
    if (!item) return null;
    for (const entry of item.comments.nodes) {
      const replies = entry.replies;
      while (replies?.pageInfo.hasNextPage) {
        const query = `query($id:ID!,$after:String!){node(id:$id){... on DiscussionComment{replies(first:100,after:$after){${page} nodes{${post} isAnswer upvoteCount}}}}}`;
        const more = await graph<{ node: { replies: Page<Post> } }>(token, query, {
          id: entry.id,
          after: replies.pageInfo.endCursor,
        });
        if (!more.node?.replies) deny(502);
        replies.nodes.push(...more.node.replies.nodes);
        replies.pageInfo = more.node.replies.pageInfo;
      }
      if (replies && replies.nodes.length !== replies.totalCount) deny(502);
      comments.push(entry);
    }
    if (!item.comments.pageInfo.hasNextPage)
      return { ...item, comments: { ...item.comments, nodes: comments } };
    cursor = item.comments.pageInfo.endCursor;
  }
}
export async function list(e: Bindings, token: string, kind: Kind, cursor: string | null) {
  const query = `${kind}(first:30,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){${page} nodes{${summary(kind)} comments{totalCount}}}`;
  return (
    await repository<Record<string, Page<Root>>>(e, token, query, ",$cursor:String", { cursor })
  )[kind];
}

type ScanPost = Pick<Post, "id" | "body">;
type ScanComment = ScanPost & { replies?: Page<ScanPost> };
type ScanRoot = ScanPost & { number: number; comments: Page<ScanComment> };

type Parent = "Issue" | "Discussion" | "DiscussionComment";

function children(type: Parent, after = "") {
  const replies = (cursor: string) => `replies(first:100${cursor}){${page} nodes{id body}}`;
  if (type === "DiscussionComment") return replies(after);
  const comment = type === "Discussion" ? `id body ${replies("")}` : "id body";
  return `comments(first:50${after}){${page} nodes{${comment}}}`;
}

async function complete<T>(token: string, type: Parent, id: string, first: Page<T>) {
  const field = type === "DiscussionComment" ? "replies" : "comments";
  const { nodes, totalCount } = first;
  let { pageInfo } = first;
  while (pageInfo.hasNextPage) {
    if (!pageInfo.endCursor || nodes.length >= totalCount) deny(502);
    const selection = children(type, ",after:$after");
    const query = `query($id:ID!,$after:String!){node(id:$id){... on ${type}{${selection}}}}`;
    const { node } = await graph<{ node: Record<string, Page<T>> }>(token, query, {
      id,
      after: pageInfo.endCursor,
    });
    const more = node?.[field];
    if (!more?.nodes.length || more.totalCount !== totalCount) deny(502);
    nodes.push(...more.nodes);
    pageInfo = more.pageInfo;
  }
  if (nodes.length !== totalCount) deny(502);
  return nodes;
}

async function scanPosts(token: string, type: "Issue" | "Discussion", item: ScanRoot) {
  const posts: ScanPost[] = [item];
  const entries = await complete(token, type, item.id, item.comments);
  for (const entry of entries) {
    posts.push(entry);
    if (type === "Issue") continue;
    if (!entry.replies) deny(502);
    const replies = await complete(token, "DiscussionComment", entry.id, entry.replies);
    for (const reply of replies) posts.push(reply);
  }
  return posts;
}

export async function* scanThreads(e: Bindings, token: string, kind: Kind) {
  const type = kind === "issues" ? "Issue" : "Discussion";
  const query = `${kind}(first:50,after:$cursor){${page} nodes{id number body ${children(type)}}}`;
  const seen = new Set<string>();
  let cursor: string | null = null;
  let count: number | undefined;
  for (;;) {
    const data: Record<string, Page<ScanRoot>> = await repository(
      e,
      token,
      query,
      ",$cursor:String",
      { cursor },
    );
    const roots = data[kind];
    count ??= roots.totalCount;
    if (roots.totalCount !== count) throw Error("Changed during reconciliation");
    for (const item of roots.nodes) {
      if (seen.has(item.id)) throw Error("Changed during reconciliation");
      seen.add(item.id);
      const posts = await scanPosts(token, type, item);
      yield { id: item.id, number: item.number, posts };
    }
    if (!roots.pageInfo.hasNextPage) {
      if (seen.size !== count) throw Error("Incomplete thread list");
      return;
    }
    cursor = roots.pageInfo.endCursor;
    if (!cursor || !roots.nodes.length || seen.size >= count) deny(502);
  }
}
