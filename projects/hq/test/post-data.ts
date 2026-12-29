export function block<T extends string, D>(type: T, data: D) {
  return { id: crypto.randomUUID(), type, schemaVersion: 1 as const, data };
}
export function prose(text: string) {
  return block("prose", [{ kind: "paragraph", content: [{ kind: "text", text }] }] as const);
}
export function attachmentBlock(handle: string, extra?: { caption?: string; source?: string }) {
  return block("attachment", { handle, ...extra });
}
export function referenceBlock(target: string, kind: "file" | "folder" = "file") {
  return block("reference", { kind, target });
}
export function opening(text: string, space = "commons") {
  return { operation: crypto.randomUUID(), space, blocks: [prose(text)] };
}
