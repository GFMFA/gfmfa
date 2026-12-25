import { Hono } from "hono";
import { z } from "zod";
import { authorizeMember, loadActors } from "./collaboration.ts";
import { enqueueNotification } from "./confirmations.ts";
import { type Bindings, deny, type Portal, title } from "./core.ts";
import { graph, installation, mutate } from "./github.ts";
import { type Page, thread } from "./upstream.ts";

type Card = {
  id: string;
  isArchived: boolean;
  value?: { optionId: string };
  content?: {
    id: string;
    number: number;
    title: string;
    url: string;
    repository: { nameWithOwner: string };
    __typename: string;
  };
};

type Board = {
  id: string;
  title: string;
  number: number;
  field?: { id: string; options: { id: string; name: string }[] };
  items: Page<Card>;
};

const info = "pageInfo{hasNextPage endCursor}";
const fields = `id title number field:field(name:"Status"){... on ProjectV2SingleSelectField{id options{id name}}}`;
const contents = `items(first:100,after:$after){${info} nodes{id isArchived value:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{optionId}} content{__typename ... on Issue{id number url title repository{nameWithOwner}} ... on PullRequest{id number url title repository{nameWithOwner}} ... on DraftIssue{id title}}}}`;

export async function board(e: Pick<Bindings, "REPO">, token: string, number: number) {
  const cards: Card[] = [];
  let after: string | null = null;
  for (;;) {
    const result: { organization: { projectV2: Board } } = await graph(
      token,
      `query($org:String!,$number:Int!,$after:String){organization(login:$org){projectV2(number:$number){${fields} ${contents}}}}`,
      { org: e.REPO.split("/")[0], number, after },
    );
    const project: Board = result.organization.projectV2;
    if (!project?.field) deny(404);
    for (const card of project.items.nodes) {
      if (card.content && !card.isArchived) cards.push(card);
    }
    if (!project.items.pageInfo.hasNextPage) {
      return {
        id: project.id,
        title: project.title,
        number,
        field: project.field,
        cards: cards.map((card) => ({
          ...card,
          external:
            card.content?.repository?.nameWithOwner.toLowerCase() !== e.REPO.toLowerCase() ||
            card.content?.__typename === "PullRequest",
        })),
      };
    }
    after = project.items.pageInfo.endCursor;
  }
}

export async function boards(e: Pick<Bindings, "REPO">, token: string) {
  const projects: Board[] = [];
  let after: string | null = null;
  for (;;) {
    const result: { organization: { projectsV2: Page<Board> } } = await graph(
      token,
      `query($org:String!,$after:String){organization(login:$org){projectsV2(first:50,after:$after,query:"is:open"){${info} nodes{${fields}}}}}`,
      { org: e.REPO.split("/")[0], after },
    );
    const page: Page<Board> = result.organization.projectsV2;
    projects.push(...page.nodes.filter((p) => p.field));
    if (!page.pageInfo.hasNextPage) {
      return Promise.all(projects.map((p) => board(e, token, p.number)));
    }
    after = page.pageInfo.endCursor;
  }
}

export const projects = new Hono<Portal>();

projects.get("/boards", async (c) => c.json(await boards(c.env, await installation(c.env))));

projects.post("/status/:number", async (c) => {
  const data = z
    .object({ project: z.int().positive(), item: title, option: title })
    .parse(await c.req.json());
  const token = await installation(c.env);
  const issue = await thread(
    c.env,
    token,
    "issues",
    z.coerce.number().int().positive().parse(c.req.param("number")),
  );
  if (!issue) deny(404);
  await authorizeMember(c, issue, await loadActors(c));
  const view = await board(c.env, token, data.project);
  if (
    !view.cards.some(
      (card) => !card.external && card.id === data.item && card.content?.id === issue.id,
    ) ||
    !view.field.options.some((o) => o.id === data.option)
  ) {
    deny();
  }
  await mutate(token, "updateProjectV2ItemFieldValue", {
    projectId: view.id,
    itemId: data.item,
    fieldId: view.field.id,
    value: { singleSelectOptionId: data.option },
  });
  await enqueueNotification(c.env, {
    kind: "issues",
    number: issue.number,
    node: issue.id,
    actor: c.var.member.id,
    reason: "state",
  });
  return c.json({ id: issue.id, number: issue.number });
});
