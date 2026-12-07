import "server-only";
import { join } from "node:path";
import { env, type Env } from "../env";
import { createLocalStorage, type LocalStorage } from "./local";
import { createS3Storage } from "./s3";
import type { FileStorage } from "./types";

export type { FileStorage, ObjectBody, ObjectHead, PresignedUpload } from "./types";
export { newStorageKey, isStorageKey } from "./keys";
export {
  ALLOWED_CONTENT_TYPES,
  isAllowedContentType,
  MAGIC_BYTES,
  matchesContentType,
  type AllowedContentType,
} from "./magic";
export { attachment } from "./s3";
export type { LocalStorage } from "./local";

type StorageConfig = Pick<
  Env,
  "STORAGE_BACKEND" | "S3_BUCKET" | "AWS_REGION" | "BETTER_AUTH_SECRET" | "APP_ENV"
>;

/** The backend `STORAGE_BACKEND` names (the env module already refuses s3 without a bucket). */
export function createStorage(config: StorageConfig): FileStorage {
  if (config.STORAGE_BACKEND === "s3" && config.S3_BUCKET) {
    return createS3Storage({ bucket: config.S3_BUCKET, region: config.AWS_REGION });
  }
  return createLocalStorage({
    dir: join(process.cwd(), ".storage"),
    secret: config.BETTER_AUTH_SECRET,
  });
}

let storage: FileStorage | undefined;

/** The process's file storage, from the env module. */
export function getStorage(): FileStorage {
  storage ??= createStorage(env());
  return storage;
}

/**
 * The local backend for the dev routes `/api/dev-storage/*`; `null` in production and whenever
 * the backend is not `local`, where those routes answer 404 (AC9).
 */
export function getLocalStorage(config: StorageConfig = env()): LocalStorage | null {
  if (config.APP_ENV === "production" || config.STORAGE_BACKEND !== "local") return null;
  return createLocalStorage({
    dir: join(process.cwd(), ".storage"),
    secret: config.BETTER_AUTH_SECRET,
  });
}
