import { vi } from "vitest";
import { api } from "./fixture.ts";

export { repo, root } from "./github-fake.ts";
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
  const { writes, handler, issues, discussions } = f.providers.github;
  vi.stubGlobal("fetch", f.providers.fetch);
  const owner = await f.login();
  const { token } = await (await f.request("/invites", { uses: 1, days: 1 }, owner)).json<{
    token: string;
  }>();
  const member = await f.login("member@example.test", token);
  async function connect() {
    const start = await f.request("/github", {}, member);
    const { url } = await start.json<{ url: string }>();
    const state = new URL(url).searchParams.get("state");
    const result = await f.request(
      "/callback?code=test&state=" + state,
      undefined,
      member + "; " + start.headers.get("set-cookie")?.split(";")[0],
    );
    if (result.status !== 302) throw Error("OAuth failed");
  }
  return {
    ...f,
    writes,
    handler,
    issues,
    discussions,
    owner,
    member,
    connect,
    faults: f.providers.faults,
  };
}
