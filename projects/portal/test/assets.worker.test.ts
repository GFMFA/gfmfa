import { afterEach, expect, it, vi } from "vitest";
import { root } from "./network.ts";
import { storage } from "./storage.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the Drive session private, stores flat in DRIVE_ROOT and serves Range bytes to Members", async () => {
  const { upload, writes, request, raw, drive } = await storage();
  const id = await upload();
  const path = `/assets/${id}`;
  expect(writes).toEqual(["bytes 0-262143/262145", "bytes 262144-262144/262145"]);
  const [stored] = drive.files.values();
  expect(stored.parents).toEqual(["root"]);
  expect(stored.appProperties).toEqual({ portalId: id });
  expect((await request(path)).status).toBe(401);
  const response = await raw(path, { range: "bytes=1-2" });
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 1-2/262145");
  expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("bc");
});

it("decouples Library Entries from immutable Assets so Library trash and purge never harm inline Assets or avatars", async () => {
  const { upload, request, raw, member, owner, drive } = await storage();
  const assetId = await upload({ name: "hero.png", mime: "image/png" });
  expect((await request("/avatar", { id: assetId }, member)).status).toBe(200);

  // Admin creates a Folder (pure D1, zero Drive calls).
  const beforeDriveFiles = drive.files.size;
  const { id: folderId } = await (await request("/folders", { name: "Brand" }, owner)).json<{
    id: string;
  }>();
  expect(drive.files.size).toBe(beforeDriveFiles);

  // Member catalogs the same Asset into root and moves/renames instantaneously in D1.
  const { id: entryId } = await (
    await request("/library/entries", { assetId, folderId: "root", name: "Banner v1" }, member)
  ).json<{ id: string }>();
  expect(
    (await request(`/library/entries/${entryId}`, { name: "Banner Final", folderId }, owner))
      .status,
  ).toBe(200);

  // Move Library Entry to Library trash -> Asset stays live and readable!
  expect((await request(`/library/entries/${entryId}`, { trash: true }, member)).status).toBe(200);
  expect((await raw(`/assets/${assetId}`, { range: "bytes=1-2" })).status).toBe(206);

  // Restore Library Entry -> back in Folder.
  expect((await request(`/library/entries/${entryId}`, { restore: true }, member)).status).toBe(
    200,
  );
  // Trash again and purge Library Entry -> ONLY the catalog link disappears; Drive bytes & Asset stay live!
  expect((await request(`/library/entries/${entryId}`, { trash: true }, member)).status).toBe(200);
  expect((await request(`/library/entries/${entryId}`, { purge: true }, member)).status).toBe(200);
  expect((await raw(`/assets/${assetId}`, { range: "bytes=1-2" })).status).toBe(206);
  expect(drive.files.size).toBe(1);
  expect((await request("/me", undefined, member)).json()).resolves.toMatchObject({
    avatar: assetId,
  });

  // Non-admin cannot physically destroy the Asset.
  expect((await request(`/assets/${assetId}/purge`, {}, member)).status).toBe(403);
  // Explicit admin physical destruction removes Drive bytes, Asset availability, and avatar reference.
  expect((await request(`/assets/${assetId}/purge`, {}, owner)).status).toBe(200);
  expect(drive.files.size).toBe(0);
  expect((await request(`/assets/${assetId}`, undefined, owner)).status).toBe(404);
  expect(await (await request("/me", undefined, member)).json()).toMatchObject({ avatar: null });
});

it("enforces Group Lead authority on Group-owned Folders and Library Entries", async () => {
  const { upload, request, member, owner, login } = await storage();
  const { id: groupId } = await (await request("/groups", { name: "Art" }, owner)).json<{
    id: string;
  }>();
  const { id: otherGroupId } = await (await request("/groups", { name: "Ops" }, owner)).json<{
    id: string;
  }>();

  const memberInfo = await (await request("/me", undefined, member)).json<{ id: string }>();
  await request(`/groups/${groupId}/roster`, { member: memberInfo.id, rank: "lead" }, owner);

  const { token } = await (await request("/invites", { uses: 1, days: 1 }, owner)).json<{
    token: string;
  }>();
  const outsider = await login("outsider@example.test", token);

  // Only admin can create top-level Folders.
  expect((await request("/folders", { name: "Top", parent: "root" }, member)).status).toBe(403);
  const { id: artFolder } = await (
    await request("/folders", { name: "Art Files", parent: "root", group: groupId }, owner)
  ).json<{ id: string }>();
  const { id: opsFolder } = await (
    await request("/folders", { name: "Ops Files", parent: "root", group: otherGroupId }, owner)
  ).json<{ id: string }>();

  // Group Lead can create a subfolder under their Group's Folder (inheriting Group ownership), not under another Group's Folder.
  expect((await request("/folders", { name: "Bad", parent: opsFolder }, member)).status).toBe(403);
  const subRes = await request("/folders", { name: "Sketches", parent: artFolder }, member);
  expect(subRes.status).toBe(200);
  const { id: subFolder } = await subRes.json<{ id: string }>();

  const assetId = await upload({ name: "draft.png", mime: "image/png" }, outsider);
  // Outsider cannot catalog into Group-owned Folder, but Group Lead can.
  expect(
    (await request("/library/entries", { assetId, folderId: subFolder }, outsider)).status,
  ).toBe(403);
  const { id: entryId } = await (
    await request("/library/entries", { assetId, folderId: subFolder }, member)
  ).json<{ id: string }>();

  // Outsider cannot modify or trash the Group Lead's entry; Group Lead can trash & purge it, then delete empty subfolder.
  expect((await request(`/library/entries/${entryId}`, { trash: true }, outsider)).status).toBe(
    403,
  );
  // Non-empty folder cannot be deleted.
  expect((await request(`/folders/${subFolder}/delete`, {}, member)).status).toBe(409);
  expect((await request(`/library/entries/${entryId}`, { trash: true }, member)).status).toBe(200);
  expect((await request(`/library/entries/${entryId}`, { purge: true }, member)).status).toBe(200);
  expect((await request(`/folders/${subFolder}/delete`, {}, member)).status).toBe(200);
});

it("re-resolves expired private attachment signatures without exposing bearer credentials", async () => {
  const { member, handler, request } = await storage();
  let n = 0;
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML: `<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=${++n}">`,
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    return url.endsWith("jwt=1")
      ? new Response(null, { status: 403 })
      : new Response("image", { headers: { "Content-Type": "image/png" } });
  };
  const response = await request("/attachments/issues/1/I_1/0", undefined, member);
  expect(response.status).toBe(200);
  expect(n).toBe(2);
});

it("supports manual redirect mode without following attachment redirects", async () => {
  const { member, handler, request } = await storage();
  handler.read = () => ({
    repository: {
      issue: {
        ...root,
        bodyHTML:
          '<img src="https://private-user-images.githubusercontent.com/1/abc.png?jwt=test">',
      },
    },
  });
  handler.extra = (url, init) => {
    expect(new Request(url, init).redirect).toBe("manual");
    return new Response(null, { status: 302, headers: { Location: "https://example.test/" } });
  };
  expect((await request("/attachments/issues/1/I_1/0", undefined, member)).status).toBe(502);
});
