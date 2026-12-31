import { checksum } from "./secrets.ts";

export const mark = "M2 2h5v8H2zm0 10h5v2H2zM9 2h5v2H9zm0 4h5v8H9z";

const key = (value: string) => value.toLowerCase().replace(/\s/g, "");

export function matches(member: { keys: string[] }, query: string) {
  const term = key(query);
  return member.keys.some((name) => key(name).includes(term));
}

export function canRevalidateList(name: string) {
  return name === "posts" || name === "drive" || name === "directory";
}

// A missing or failed digest must never prevent a fresh, authorized read.
export async function listDigest(body: string) {
  // An empty list takes fewer bytes than the 77-byte HTTP/1.1 digest header.
  if (body.length <= 77) return undefined;
  try {
    if (globalThis.crypto?.subtle) return await checksum(body);
  } catch {
    console.warn("Unable to verify the list digest. Using a full response.");
  }
  return undefined;
}

// Compact 64-bit FNV-1a digest of a Member's live identity and visible Space
// access envelope. Safe to transmit in HTTP headers without exposing names.
export function scopeDigest(
  me: { id: string; orgAdmin: boolean; displayName: string; realName: string; avatar?: string },
  spaces: {
    id: string;
    name: string;
    accessSince: number;
    archived?: number;
    steward: boolean;
    following: boolean;
  }[],
) {
  const input =
    [me.id, me.orgAdmin ? 1 : 0, me.displayName, me.realName, me.avatar ?? ""].join("\0") +
    "\x01" +
    spaces
      .map((s) =>
        [s.id, s.accessSince, s.name, s.archived ?? 0, s.steward ? 1 : 0, s.following ? 1 : 0].join(
          "\0",
        ),
      )
      .join("\x02");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}
