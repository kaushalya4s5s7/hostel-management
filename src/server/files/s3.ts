import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { FileStorage, ObjectBody, ObjectHead, ObjectWriter } from "./types";

/** Multipart parts are 8 MB (S3 needs 5 MB or more for every part but the last). */
export const PART_BYTES = 8 * 1024 * 1024;
/** `DeleteObjects` takes at most 1,000 keys. */
export const DELETE_BATCH = 1000;

/**
 * The production backend (ADR-011): a private bucket, credentials from the runtime's role (the
 * SSR compute role needs only `s3:PutObject` and `s3:GetObject` on `org/*`; `putObject` is the
 * server-side write of files the app made itself, such as invoice PDFs). `confirmUpload`
 * reads the first bytes with a ranged GetObject, so no permission beyond GetObject is needed
 * (HeadObject is authorised by `s3:GetObject` too, but the ranged read gives size and bytes at
 * once). `client` is injectable: tests build the presigned POST with fake credentials and never
 * call AWS.
 */
export function createS3Storage(config: {
  bucket: string;
  region: string;
  client?: S3Client;
}): FileStorage {
  const client = config.client ?? new S3Client({ region: config.region });
  return {
    async presignUpload({ key, contentType, maxBytes, expiresInSeconds }) {
      const post = await createPresignedPost(client, {
        Bucket: config.bucket,
        Key: key,
        Conditions: [
          ["content-length-range", 1, maxBytes],
          ["eq", "$Content-Type", contentType],
        ],
        Fields: { "Content-Type": contentType },
        Expires: expiresInSeconds,
      });
      return { url: post.url, fields: post.fields };
    },

    async presignDownload({ key, fileName, contentType, expiresInSeconds }) {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: key,
          // The file downloads, never renders in the app's origin.
          ResponseContentDisposition: attachment(fileName),
          ResponseContentType: contentType,
        }),
        { expiresIn: expiresInSeconds },
      );
    },

    async putObject({ key, body, contentType }) {
      // Server-side encryption is the bucket's default (ADR-011); the role needs s3:PutObject.
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    },

    async writeObject(key, contentType): Promise<ObjectWriter> {
      const { UploadId } = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: config.bucket,
          Key: key,
          ContentType: contentType,
        }),
      );
      if (!UploadId) throw new Error("writeObject: no upload id");
      const parts: CompletedPart[] = [];
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      let total = 0;
      let spent = false;
      const flush = async () => {
        if (pendingBytes === 0 && parts.length > 0) return;
        const body = Buffer.concat(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
        const partNumber = parts.length + 1;
        const out = await client.send(
          new UploadPartCommand({
            Bucket: config.bucket,
            Key: key,
            UploadId,
            PartNumber: partNumber,
            Body: body,
          }),
        );
        parts.push({ ETag: out.ETag, PartNumber: partNumber });
      };
      const abort = async () => {
        if (spent) return;
        spent = true;
        await client
          .send(new AbortMultipartUploadCommand({ Bucket: config.bucket, Key: key, UploadId }))
          .catch(() => undefined);
      };
      return {
        async write(chunk) {
          if (spent) throw new Error("writeObject: writer is spent");
          pending.push(chunk);
          pendingBytes += chunk.length;
          total += chunk.length;
          while (pendingBytes >= PART_BYTES) {
            const all = Buffer.concat(pending, pendingBytes);
            const rest = all.subarray(PART_BYTES);
            pending = [all.subarray(0, PART_BYTES)];
            pendingBytes = PART_BYTES;
            try {
              await flush();
            } catch (error) {
              await abort();
              throw error;
            }
            pending = rest.length > 0 ? [rest] : [];
            pendingBytes = rest.length;
          }
        },
        async finish() {
          if (spent) throw new Error("writeObject: writer is spent");
          try {
            // The last part (or the only one) may be any size, even empty for an empty object.
            if (pendingBytes > 0 || parts.length === 0) await flush();
            await client.send(
              new CompleteMultipartUploadCommand({
                Bucket: config.bucket,
                Key: key,
                UploadId,
                MultipartUpload: { Parts: parts },
              }),
            );
          } catch (error) {
            await abort();
            throw error;
          }
          spent = true;
          return { sizeBytes: total };
        },
        abort,
      };
    },

    async deleteObjects(keys) {
      for (let start = 0; start < keys.length; start += DELETE_BATCH) {
        const batch = keys.slice(start, start + DELETE_BATCH);
        const out = await client.send(
          new DeleteObjectsCommand({
            Bucket: config.bucket,
            // Quiet: only failures are reported. A missing key is not one.
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        if (out.Errors && out.Errors.length > 0) {
          throw new Error(`deleteObjects: ${out.Errors.length} keys were not deleted`);
        }
      }
    },

    async getObject(key, maxBytes): Promise<ObjectBody> {
      try {
        // One byte more than the limit tells an object over it from one exactly at it.
        const out = await client.send(
          new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: `bytes=0-${maxBytes}` }),
        );
        const bytes = (await out.Body?.transformToByteArray()) ?? new Uint8Array();
        const total = /\/(\d+)$/.exec(out.ContentRange ?? "")?.[1];
        const sizeBytes = total ? Number(total) : bytes.length;
        if (sizeBytes > maxBytes) return { exists: true, sizeBytes, body: null };
        return { exists: true, sizeBytes, body: bytes };
      } catch (error) {
        const name = (error as { name?: string }).name;
        if (name === "NoSuchKey" || name === "NotFound") return { exists: false };
        if (name === "InvalidRange") return { exists: true, sizeBytes: 0, body: new Uint8Array() };
        throw error;
      }
    },

    async readHead(key, bytes): Promise<ObjectHead> {
      try {
        const out = await client.send(
          new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
        );
        const head = (await out.Body?.transformToByteArray()) ?? new Uint8Array();
        // "bytes 0-11/2048": the total is the object's size.
        const total = /\/(\d+)$/.exec(out.ContentRange ?? "")?.[1];
        return { exists: true, sizeBytes: total ? Number(total) : head.length, head };
      } catch (error) {
        const name = (error as { name?: string }).name;
        if (name === "NoSuchKey" || name === "NotFound") return { exists: false };
        // A range on an empty object is not satisfiable: it exists, with no bytes.
        if (name === "InvalidRange") return { exists: true, sizeBytes: 0, head: new Uint8Array() };
        throw error;
      }
    },
  };
}

/** `attachment; filename="…"` with anything that could break out of the header removed. */
export function attachment(fileName: string): string {
  const safe = fileName.replace(/[^\w.() -]+/g, "_").slice(0, 120) || "document";
  return `attachment; filename="${safe}"`;
}
