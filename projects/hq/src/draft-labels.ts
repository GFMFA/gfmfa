import type { Env } from "../cloudflare.config.ts";
import { readConsistent, requireActor, requireThat, tagRead } from "./database.ts";
import { readAccess, spaceListStmts } from "./scope.ts";

interface Targets {
  members: string[];
  citations?: { id: string; entries: string[]; before?: number };
}

export function draftLabels(env: Env, token: string, { members, citations }: Targets) {
  return readConsistent(env, async (r) => {
    // Drive the lookups from the draft, even when a Post has thousands of Entries.
    const [actor, people, posts, spaces, managers, joined, follows, entries] = await r.batch([
      r.actor(token),
      r.sql(
        `SELECT m.id, coalesce(nullif(m.display_name, ''), m.real_name) AS name, m.updated_at
         FROM json_each(?) ids CROSS JOIN members m WHERE m.id = ids.value AND m.active = 1`,
        JSON.stringify(members),
      ),
      ...(citations
        ? [
            r.sql(
              "SELECT space_id, last_seq FROM posts WHERE id = ? AND trashed = 0",
              citations.id,
            ),
            ...spaceListStmts(r, token),
            r.sql(
              `SELECT e.id, e.seq FROM json_each(?) ids CROSS JOIN entries e
               WHERE e.id = ids.value AND e.post_id = ? AND e.trashed = 0`,
              JSON.stringify(citations.entries),
              citations.id,
            ),
          ]
        : []),
    ]);
    const numbers: Record<string, number> = {};
    if (citations) {
      const post = posts.results[0] as { space_id: string; last_seq: number } | undefined;
      requireThat(post);
      readAccess(r, actor, [spaces, managers, joined, follows], post.space_id);
      const before = citations.before ?? post.last_seq + 1;
      for (const row of entries.results as { id: string; seq: number }[]) {
        if (row.seq < before) numbers[row.id] = row.seq;
      }
    } else {
      r.observe(requireActor(actor), []);
    }
    const names: Record<string, string> = {};
    let revision = r.revision;
    for (const row of people.results as { id: string; name: string; updated_at: number }[]) {
      names[row.id] = row.name;
      revision = Math.max(revision, row.updated_at);
    }
    return tagRead({ names, numbers }, revision, r.token);
  });
}
