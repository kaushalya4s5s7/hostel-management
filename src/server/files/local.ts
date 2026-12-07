import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isStorageKey } from "./keys";
import { attachment } from "./s3";
import type { FileStorage, ObjectBody, ObjectHead, ObjectWriter } from "./types";

/*
 * The development and test backend (spec residents "Storage backends"). Files live in a
 * git-ignored folder; signed, expiring tokens stand in for presigned POST and GET, served by
 * `/api/dev-storage/*`, which answer 404 in production. The browser flow is the same as S3's.
 */

export const DEV_UPLOAD_PATH = "/api/dev-storage/upload";
export const DEV_DOWNLOAD_PATH = "/api/dev-storage/download";

interface UploadClaim {
  p: "u";
  k: string;
  t: string;
  m: number;
  e: number;
}
interface DownloadClaim {
  p: "d";
  k: string;
  f: string;
  t: string;
  e: number;
}
type Claim = UploadClaim | DownloadClaim;

export interface LocalStorage extends FileStorage {
  /** The dev upload route: stores `bytes` if the token is valid for them; else `null`. */
  acceptUpload(
    token: string,
    contentType: string,
    bytes: Uint8Array,
  ): Promise<{ key: string } | null>;
  /** The dev download route: the file behind a valid, unexpired token; else `null`. */
  serveDownload(
    token: string,
  ): Promise<{ bytes: Uint8Array; fileName: string; contentType: string } | null>;
}

export function createLocalStorage(config: {
  dir: string;
  secret: string;
  now?: () => number;
}): LocalStorage {
  const now = config.now ?? Date.now;
  const sign = (payload: string) =>
    createHmac("sha256", config.secret).update(payload).digest("base64url");
  const issue = (claim: Claim) => {
    const payload = Buffer.from(JSON.stringify(claim)).toString("base64url");
    return `${payload}.${sign(payload)}`;
  };
  const verify = (token: string, purpose: Claim["p"]): Claim | null => {
    const [payload, signature, ...rest] = token.split(".");
    if (!payload || !signature || rest.length > 0) return null;
    const expected = Buffer.from(sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const claim = JSON.parse(Buffer.from(payload, "base64url").toString()) as Claim;
      if (claim.p !== purpose || claim.e <= now() || !isStorageKey(claim.k)) return null;
      return claim;
    } catch {
      return null;
    }
  };
  const pathOf = (key: string) => join(config.dir, key);

  return {
    async presignUpload({ key, contentType, maxBytes, expiresInSeconds }) {
      const token = issue({
        p: "u",
        k: key,
        t: contentType,
        m: maxBytes,
        e: now() + expiresInSeconds * 1000,
      });
      return { url: DEV_UPLOAD_PATH, fields: { token, "Content-Type": contentType } };
    },

    async presignDownload({ key, fileName, contentType, expiresInSeconds }) {
      const token = issue({
        p: "d",
        k: key,
        f: fileName,
        t: contentType,
        e: now() + expiresInSeconds * 1000,
      });
      return `${DEV_DOWNLOAD_PATH}?token=${encodeURIComponent(token)}`;
    },

    async readHead(key, bytes): Promise<ObjectHead> {
      if (!isStorageKey(key)) return { exists: false };
      try {
        const { size } = await stat(pathOf(key));
        const file = await open(pathOf(key), "r");
        try {
          const buffer = new Uint8Array(Math.min(bytes, size));
          await file.read(buffer, 0, buffer.length, 0);
          return { exists: true, sizeBytes: size, head: buffer };
        } finally {
          await file.close();
        }
      } catch {
        return { exists: false };
      }
    },

    async getObject(key, maxBytes): Promise<ObjectBody> {
      if (!isStorageKey(key)) return { exists: false };
      try {
        const { size } = await stat(pathOf(key));
        if (size > maxBytes) return { exists: true, sizeBytes: size, body: null };
        const bytes = await readFile(pathOf(key));
        return { exists: true, sizeBytes: bytes.length, body: new Uint8Array(bytes) };
      } catch {
        return { exists: false };
      }
    },

    async putObject({ key, body }) {
      if (!isStorageKey(key)) throw new Error("putObject: not a storage key");
      await mkdir(dirname(pathOf(key)), { recursive: true });
      // Written beside the key and renamed over it, so a reader never sees half a file.
      const temporary = `${pathOf(key)}.${randomUUID()}.tmp`;
      await writeFile(temporary, body);
      await rename(temporary, pathOf(key));
    },

    async writeObject(key): Promise<ObjectWriter> {
      if (!isStorageKey(key)) throw new Error("writeObject: not a storage key");
      await mkdir(dirname(pathOf(key)), { recursive: true });
      // Written beside the key and renamed at `finish`, so the object never exists half-written.
      const partial = `${pathOf(key)}.partial`;
      const file = await open(partial, "w");
      let size = 0;
      let spent = false;
      return {
        async write(chunk) {
          if (spent) throw new Error("writeObject: writer is spent");
          await file.write(chunk);
          size += chunk.length;
        },
        async finish() {
          if (spent) throw new Error("writeObject: writer is spent");
          spent = true;
          await file.close();
          await rename(partial, pathOf(key));
          return { sizeBytes: size };
        },
        async abort() {
          if (spent) return;
          spent = true;
          await file.close().catch(() => undefined);
          await rm(partial, { force: true });
        },
      };
    },

    async deleteObjects(keys) {
      for (const key of keys) {
        if (isStorageKey(key)) await rm(pathOf(key), { force: true });
      }
    },

    async acceptUpload(token, contentType, bytes) {
      const claim = verify(token, "u") as UploadClaim | null;
      // The same conditions S3's policy enforces: type and 1..max bytes.
      if (!claim || claim.t !== contentType) return null;
      if (bytes.length < 1 || bytes.length > claim.m) return null;
      await mkdir(dirname(pathOf(claim.k)), { recursive: true });
      await writeFile(pathOf(claim.k), bytes);
      return { key: claim.k };
    },

    async serveDownload(token) {
      const claim = verify(token, "d") as DownloadClaim | null;
      if (!claim) return null;
      try {
        return { bytes: await readFile(pathOf(claim.k)), fileName: claim.f, contentType: claim.t };
      } catch {
        return null;
      }
    },
  };
}

export { attachment };
