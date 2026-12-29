import { createContext } from "react";
import type { Start } from "../index.ts";
import type { Member } from "../records.ts";
export type Summary = NonNullable<Start["home"]>["spaces"][number];
export type ViewerIdentity = Pick<Member, "id" | "displayName" | "realName" | "avatar">;
export function spacePath(id: string) {
  return id === "commons" ? "/" : `/s/${id}`;
}

export const VisibleSpaces = createContext<Summary[]>([]);
export const CurrentMember = createContext<ViewerIdentity | undefined>(undefined);
