export function prose(text: string) {
  return {
    id: crypto.randomUUID(),
    type: "prose",
    schemaVersion: 1,
    data: [{ kind: "paragraph", content: [{ kind: "text", text }] }],
  } as const;
}
export function opening(text: string, space = "commons") {
  return { operation: crypto.randomUUID(), space, blocks: [prose(text)] };
}
