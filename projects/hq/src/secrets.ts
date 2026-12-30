const encoder = new TextEncoder();

export function opaque() {
  return crypto.randomUUID();
}

export async function digest(key: string, ...fields: string[]) {
  const signing = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", signing, encoder.encode(JSON.stringify(fields)));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
