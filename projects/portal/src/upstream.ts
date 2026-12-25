import { type Bindings, deny, now } from "./core.ts";
import { parseTemplates, type TemplateCatalog } from "./forms.ts";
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
export type Contribution = {
  id: string;
  body: string;
  author: { id?: string; login: string } | null;
  url: string;
  updatedAt: string;
  bodyHTML: string;
  replies?: Page<Contribution>;
  isAnswer?: boolean;
};
export type RootThread = Contribution & {
  title: string;
  number: number;
  comments: Page<Contribution>;
  poll?: {
    question: string;
    options: Page<{ id: string; option: string; totalVoteCount: number }>;
  };
  category?: Term;
  issueType?: Term;
  labels: Page<Term>;
  state?: string;
  isAnswered?: boolean;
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
      .filter((f) => f.type === "file" && /\.ya?ml$/i.test(f.name))
      .map(async (f) => {
        const r = await github(`${base}/${encodeURIComponent(f.name)}`, token, {
          headers: { Accept: "application/vnd.github.raw+json" },
        });
        if (!r.ok) deny(502);
        return { name: f.name, source: await r.text() };
      }),
  );
}

export async function templates(e: Bindings, token: string): Promise<TemplateCatalog> {
  const cached = await e.DB.prepare("SELECT value FROM cache WHERE key='templates' AND expires>?")
    .bind(now())
    .first<string>("value");
  if (cached) return JSON.parse(cached);
  const files = (await templateFiles(e, token)) ?? [];
  const result = parseTemplates(files);
  await e.DB.prepare("INSERT OR REPLACE INTO cache VALUES('templates',?,?)")
    .bind(now() + 300, JSON.stringify(result))
    .run();
  return result;
}

const common = "id body updatedAt url author{login ... on User{id}}";
const page = "pageInfo{hasNextPage endCursor} totalCount";

function summary(kind: Kind) {
  return `${common} title number labels(first:100){nodes{id name}} ${kind === "issues" ? "issueType{id name} state" : "category{id name slug isAnswerable} poll{question options(first:100){nodes{id option totalVoteCount}}} isAnswered"}`;
}

export async function thread(e: Bindings, token: string, kind: Kind, number: number) {
  const field = kind === "issues" ? "issue" : "discussion";
  const contribution = `${common} bodyHTML`;
  const comment =
    kind === "issues"
      ? contribution
      : `${contribution} isAnswer replies(first:100){${page} nodes{${contribution} isAnswer}}`;
  const query = `${field}(number:$number){${summary(kind)} bodyHTML comments(first:50,after:$cursor){${page} nodes{${comment}}}}`;
  let cursor: string | null = null;
  const comments: Contribution[] = [];
  for (;;) {
    const data: Record<string, RootThread> = await repository(
      e,
      token,
      query,
      ",$number:Int!,$cursor:String",
      { number, cursor },
    );
    const rootThread: RootThread = data[field];
    if (!rootThread) return null;
    for (const entry of rootThread.comments.nodes) {
      const replies = entry.replies;
      while (replies?.pageInfo.hasNextPage) {
        const replyQuery = `query($id:ID!,$after:String!){node(id:$id){... on DiscussionComment{replies(first:100,after:$after){${page} nodes{${contribution} isAnswer}}}}}`;
        const more = await graph<{ node: { replies: Page<Contribution> } }>(token, replyQuery, {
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
    if (!rootThread.comments.pageInfo.hasNextPage) {
      return { ...rootThread, comments: { ...rootThread.comments, nodes: comments } };
    }
    cursor = rootThread.comments.pageInfo.endCursor;
  }
}

export async function list(e: Bindings, token: string, kind: Kind, cursor: string | null) {
  const query = `${kind}(first:30,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){${page} nodes{${summary(kind)} comments{totalCount}}}`;
  return (
    await repository<Record<string, Page<RootThread>>>(e, token, query, ",$cursor:String", {
      cursor,
    })
  )[kind];
}

export function flattenContributions(rootThread: RootThread): Contribution[] {
  return [
    rootThread,
    ...rootThread.comments.nodes.flatMap((p) => [p, ...(p.replies?.nodes ?? [])]),
  ];
}
