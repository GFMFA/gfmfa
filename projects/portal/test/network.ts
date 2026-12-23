import { vi } from "vitest";
import { api } from "./fixture.ts";
export const root = {
  id: "I_1",
  number: 1,
  title: "Walk",
  body: "Intro",
  author: { id: "U_1", login: "native" },
  comments: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } },
  labels: { nodes: [] },
  assignees: { nodes: [] },
  issueType: { name: "Task" },
  state: "OPEN",
};
export const repo = {
  id: "R",
  issueTypes: { nodes: [{ name: "Task", id: "T" }] },
  labels: { nodes: [] },
  discussionCategories: { nodes: [] },
  issue: root,
};
export async function network() {
  const f = await api();
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign"],
  );
  Object.assign(f.bindings, {
    APP_KEY: btoa(
      String.fromCharCode(
        ...new Uint8Array(
          (await crypto.subtle.exportKey(
            "pkcs8",
            (keys as CryptoKeyPair).privateKey,
          )) as ArrayBuffer,
        ),
      ),
    ),
  });
  const writes: { query: string; variables: { input: Record<string, unknown> }; auth: string }[] =
    [];
  const handler = {
    errors: undefined as { type: string; path: string[] }[] | undefined,
    read: (_query: string): unknown => ({ repository: repo }),
    write: (_query: string): unknown => ({ createIssue: { issue: root } }),
    extra: (url: string, _init: RequestInit): Response | Promise<Response> => {
      throw Error(url);
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/app/installations/1/access_tokens"))
      return Response.json({ token: "ghs_app" });
    if (url.endsWith("/graphql")) {
      const { query, variables } = JSON.parse(String(init.body));
      const mutation = query.startsWith("mutation");
      if (mutation)
        writes.push({
          query,
          variables,
          auth: new Headers(init.headers).get("Authorization") ?? "",
        });
      return Response.json({
        data: mutation ? handler.write(query) : handler.read(query),
        errors: mutation ? handler.errors : undefined,
      });
    }
    if (url.endsWith("/contents/.github/ISSUE_TEMPLATE"))
      return new Response(null, { status: 404 });
    return handler.extra(url, init);
  });
  const owner = await f.login();
  const { token } = await (await f.request("/invites", { uses: 1, days: 1 }, owner)).json<{
    token: string;
  }>();
  const member = await f.login("member@example.test", token);
  return { ...f, writes, handler, owner, member };
}
