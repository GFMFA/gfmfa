import type { Block, Lead } from "./content.ts";

export interface Member {
  profileVersion: number;
  authVersion?: number;
  updatedAt?: number;
  readUpdatedAt?: number;
  id: string;
  email: string;
  realName: string;
  displayName: string;
  bio: string;
  avatar?: string;
  contacts: string;
  orgAdmin: boolean;
  active: boolean;
  activation: number;
  keys?: string[];
}

export interface Space {
  version: number;
  stateVersion?: number;
  contentVersion?: number;
  driveVersion?: number;
  updatedAt?: number;
  id: string;
  name: string;
  commons: boolean;
  archived?: number;
  quietThrough?: number;
  orphaned?: number;
  created: number;
  description: string;
  private: boolean;
  managers: string[];
  joined: Record<string, number>;
  follows: Record<string, number>;
}

export interface Invitation {
  operation: string;
  hours: number;
  id: string;
  issuer: string;
  auditId: string;
  uses: number;
  email?: string;
  revoked?: boolean;
  due: number | null;
  failures: number;
  note: string;
  expires: number;
  redeemed: string[];
  version?: number;
}

export interface Audit {
  id: string;
  actor: string;
  target: string;
  action: string;
  at: number;
  revision: number;
  space?: string;
}

export interface Post {
  published: number;
  reactionsThrough?: number;
  quietThrough?: number;
  trashed?: boolean;
  last: number;
  activity: number;
  locked?: boolean;
  pinned?: number;
  id: string;
  space: string;
  created: number;
  updatedAt?: number;
}

export interface EntryMeta {
  attachments?: string[];
  links?: string[];
  urls?: string[];
}

export interface Entry {
  lead?: Lead;
  meta?: EntryMeta;
  quietThrough?: number;
  trashed?: boolean;
  unavailable?: boolean;
  replyTo?: string;
  version: number;
  published: number;
  edited?: number;
  id: string;
  post: string;
  space: string;
  seq: number;
  author: string;
  title: string;
  blocks: Block[];
  summary: string;
  created: number;
}

export interface Removal {
  removal: string;
  id: string;
  kind: "entry" | "post";
  post: string;
  space: string;
  actor: string;
  steward: boolean;
  at: number;
  expires: number;
}

export interface Recycled {
  removal: string;
  id: string;
  kind: "file" | "folder";
  parent?: string;
  space: string;
  actor: string;
  steward: boolean;
  at: number;
  expires: number;
}

export interface Upload {
  id: string;
  batch: string;
  kind: "avatar" | "file" | "attachment";
  post?: string;
  name: string;
  space: string;
  parent?: string;
  bytes: number;
  sha256: string;
}

export interface Transfer extends Upload {
  member: string;
  physical: string;
  uri?: string;
  offset: number;
  expires: number;
  file?: string;
  handle?: string;
}

export interface Physical {
  id: string;
  bytes: number;
  state: "uploading" | "live" | "deleting";
  failures: number;
  sha256: string;
  expires: number;
  claim: number;
  created?: number;
}

export interface Handle {
  id: string;
  physical: string;
  bytes: number;
  name: string;
  mime: string;
  owner: string;
  space: string;
  kind: "avatar" | "file" | "attachment" | "draft";
  expires?: number;
  post?: string;
}

export interface DriveItem {
  handle?: string;
  bytes?: number;
  mime?: string;
  id: string;
  kind: "folder" | "file";
  space: string;
  parent?: string;
  name: string;
  created: number;
  creator: string;
  removed?: string;
  version: number;
}

export interface Reaction {
  id: string;
  member: string;
  symbol: string;
  entry: string;
  post: string;
  space: string;
}

export interface Notice {
  id: string;
  recipient: string;
  revision: number;
  kind: "correct-name" | "admit" | "succeed" | "lock" | "unlock" | "trash" | "purge";
  target?: string;
  reason?: string;
  space?: string;
  at: number;
}

export interface Challenge {
  id: string;
  target?: string;
  forMember?: string;
  operator?: string;
  purpose?: "原邮箱" | "新邮箱" | "重新启用" | "找回账号";
  issuer?: string;
  invitation?: string;
  nonce: string;
  codeHash?: string;
  expires: number;
  attempts: number;
  sent: number;
  due: number | null;
  failures: number;
}
