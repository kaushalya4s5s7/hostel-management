import { randomUUID } from "node:crypto";

const KEY = /^org\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/;

/** `org/<orgId>/<uuid>`: tenant prefix for the bucket policy, and never a file name. */
export function newStorageKey(orgId: string): string {
  return `org/${orgId}/${randomUUID()}`;
}

/** Whether `key` has the shape of a storage key (and so can't climb out of a folder). */
export function isStorageKey(key: string): boolean {
  return KEY.test(key);
}
