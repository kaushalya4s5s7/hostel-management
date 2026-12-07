import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { FileStorage, ObjectHead } from "./types";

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
