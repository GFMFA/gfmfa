import { createContext } from "react";
import type { Start } from "../index.ts";
export type Summary = NonNullable<Start["home"]>["spaces"][number];
export function spacePath(id: string) {
  return id === "commons" ? "/" : `/s/${id}`;
}

export const VisibleSpaces = createContext<Summary[]>([]);
