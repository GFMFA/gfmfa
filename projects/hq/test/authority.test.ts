import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/admission.ts";
import { invitations, invite } from "../src/invitations.ts";
import { forceSignOut, setOrgAdmin, signOut } from "../src/members.ts";
import { bootstrap, colleague, login, noWrites, site } from "./site.ts";

// #100, #107, ADR 0016. D1 serializes both commits, regardless of who wins.
test("racing peer demotions leave one active Org Admin and revoke the loser's invitations", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const first = await bootstrap(env, messages);
  const second = await colleague(setup, first);
  const a = (await home(env, first)).me;
  const b = (await home(env, second)).me;
  await setOrgAdmin(env, first, { id: b.id, orgAdmin: true });
  const linkA = await invite(env, first);
  const linkB = await invite(env, second);
  const results = await Promise.allSettled([
    setOrgAdmin(env, first, { id: b.id, orgAdmin: false }),
    setOrgAdmin(env, second, { id: a.id, orgAdmin: false }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const survivor = (await home(env, first)).me.orgAdmin ? first : second;
  const former = survivor === first ? second : first;
  const invites = await invitations(env, survivor);
  const lost = survivor === first ? linkB : linkA;
  assert.equal(invites.find((row) => row.id === lost.id)?.state, "revoked");
  await assert.rejects(invitations(env, former));
  await assert.rejects(
    setOrgAdmin(env, survivor, { id: (await home(env, survivor)).me.id, orgAdmin: false }),
  );
});

// #100 synchronous authorization ledger. The write limit is external to HQ.
test("an unconfirmed ledger append cannot grant Org Admin authority", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const first = await bootstrap(env, messages);
  const second = await colleague(setup, first);
  const { me } = await home(env, second);
  await assert.rejects(
    setOrgAdmin(noWrites(env), first, { id: me.id, orgAdmin: true }),
    /稍后重试/,
  );
  await assert.rejects(invitations(env, second));
  assert.equal((await home(env, second)).me.orgAdmin, false);
});

// #100. A forced sign-out is D1-only and never deactivates the Member.
test("all sign-out scopes work independently of ledger availability", async () => {
  const setup = await site();
  const { env, messages } = setup;
  const orgAdmin = await bootstrap(env, messages);
  const first = await colleague(setup, orgAdmin);
  const second = await login(setup, "li@example.org");
  const id = (await home(env, first)).me.id;
  await signOut(env, first, { all: false });
  await assert.rejects(home(env, first));
  assert.equal((await home(env, second)).me.id, id);
  const next = await login(setup, "li@example.org");
  await signOut(env, second, { all: true });
  await assert.rejects(home(env, second));
  await assert.rejects(home(env, next));
  const recovered = await login(setup, "li@example.org");
  await assert.rejects(forceSignOut(env, recovered, { id: (await home(env, orgAdmin)).me.id }));
  await forceSignOut(noWrites(env), orgAdmin, { id });
  await assert.rejects(home(env, recovered));
  assert.equal((await home(env, await login(setup, "li@example.org"))).me.id, id);
});

// #107. A vanished head must also stop the next protected commit on a live installation.
test("losing the ledger head prevents a role mutation without closing ordinary reads", async () => {
  const source = await site();
  const { env, messages } = source;
  const orgAdmin = await bootstrap(env, messages);
  const other = await colleague(source, orgAdmin);
  const id = (await home(env, other)).me.id;
  await setOrgAdmin(env, orgAdmin, { id, orgAdmin: true });
  await env.VAULT.delete("ledger/head");
  await assert.rejects(setOrgAdmin(env, orgAdmin, { id, orgAdmin: false }), /安全记录/);
  assert.equal((await home(env, other)).me.orgAdmin, true);
});
