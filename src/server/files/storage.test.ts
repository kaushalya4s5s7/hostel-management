import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import { parseEnv } from "../env";
import { getLocalStorage } from "./index";
import { isStorageKey, newStorageKey } from "./keys";
import { createLocalStorage } from "./local";
import { matchesContentType } from "./magic";
import { createS3Storage } from "./s3";

/**
 * File storage without a database or AWS (residents-03): AC9 (production needs s3 and a
 * bucket, the dev routes are off in production, keys never carry a file name), the S3
 * presigned POST and GET built with fake credentials (never sent), the local backend's signed
 * tokens and the magic-number check.
 */
const ORG = "0a1b2c3d-1111-4222-8333-444455556666";
const secret = "test-only-secret-0123456789abcdef-files";
const valid = {
  DATABASE_URL: "postgres://app_rw:pw@localhost:5432/hostel?sslmode=verify-full",
  BETTER_AUTH_SECRET: secret,
};

describe("storage configuration (AC9)", () => {
  const production = {
    ...valid,
    APP_ENV: "production",
    // The demo: the only production setup that may keep the simulated provider.
    DEMO_MODE: "true",
    BETTER_AUTH_URL: "https://hostel.example",
    MAIL_BACKEND: "ses",
    MAIL_FROM: "no-reply@hostel.example",
    // billing: the job runner's secret is required in production (ADR-023).
    JOB_RUNNER_SECRET: "storage-test-job-runner-secret-0123456789abcdef",
    // payments: the webhook secret is required in production (ADR-025).
    PAYMENT_WEBHOOK_SECRET: "storage-test-payment-webhook-secret-0123456789",
  };

  it("refuses to start in production unless STORAGE_BACKEND=s3 and S3_BUCKET are set", () => {
    expect(() => parseEnv(production)).toThrow(
      /STORAGE_BACKEND: must be s3 when APP_ENV=production/,
    );
    expect(() => parseEnv({ ...production, STORAGE_BACKEND: "s3" })).toThrow(
      /S3_BUCKET: is required when STORAGE_BACKEND=s3/,
    );
    const ok = parseEnv({ ...production, STORAGE_BACKEND: "s3", S3_BUCKET: "hostel-docs-1" });
    expect(ok).toMatchObject({
      STORAGE_BACKEND: "s3",
      AWS_REGION: "ap-south-1",
      MAX_UPLOAD_BYTES: 5_242_880,
    });
  });

  it("defaults to the local backend outside production", () => {
    expect(parseEnv(valid).STORAGE_BACKEND).toBe("local");
  });

  it("serves the local dev routes only outside production", () => {
    const base = { BETTER_AUTH_SECRET: secret, S3_BUCKET: undefined, AWS_REGION: "ap-south-1" };
    expect(
      getLocalStorage({ ...base, APP_ENV: "development", STORAGE_BACKEND: "local" }),
    ).not.toBeNull();
    expect(
      getLocalStorage({ ...base, APP_ENV: "production", STORAGE_BACKEND: "local" }),
    ).toBeNull();
    expect(getLocalStorage({ ...base, APP_ENV: "development", STORAGE_BACKEND: "s3" })).toBeNull();
  });

  it("keys are org/<orgId>/<uuid> and never contain a file name", () => {
    const key = newStorageKey(ORG);
    expect(key).toMatch(/^org\/0a1b2c3d-1111-4222-8333-444455556666\/[0-9a-f-]{36}$/);
    expect(isStorageKey(key)).toBe(true);
    expect(isStorageKey("org/x/../../etc/passwd")).toBe(false);
    expect(isStorageKey(`${key}.png`)).toBe(false);
  });
});

describe("S3 presigned URLs (built with fake credentials, never sent)", () => {
  const client = new S3Client({
    region: "ap-south-1",
    credentials: { accessKeyId: "AKIAFAKEFAKEFAKEFAKE", secretAccessKey: "fake-secret" },
  });
  const storage = createS3Storage({ bucket: "hostel-docs-1", region: "ap-south-1", client });
  const key = newStorageKey(ORG);

  it("limits the POST to the key, the type and the size range", async () => {
    const post = await storage.presignUpload({
      key,
      contentType: "image/png",
      maxBytes: 5_242_880,
      expiresInSeconds: 900,
    });
    expect(post.url).toContain("hostel-docs-1");
    const policy = JSON.parse(Buffer.from(post.fields.Policy!, "base64").toString()) as {
      conditions: unknown[];
    };
    expect(policy.conditions).toContainEqual(["content-length-range", 1, 5_242_880]);
    expect(policy.conditions).toContainEqual(["eq", "$Content-Type", "image/png"]);
    expect(policy.conditions).toContainEqual({ bucket: "hostel-docs-1" });
    expect(policy.conditions).toContainEqual({ key });
    expect(post.fields.key).toBe(key);
  });

  it("makes a 60 second GET served as an attachment", async () => {
    const url = new URL(
      await storage.presignDownload({
        key,
        fileName: 'a"b\r\nc.pdf',
        contentType: "application/pdf",
        expiresInSeconds: 60,
      }),
    );
    expect(url.searchParams.get("X-Amz-Expires")).toBe("60");
    const disposition = url.searchParams.get("response-content-disposition")!;
    expect(disposition.startsWith("attachment;")).toBe(true);
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(url.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(url.pathname).toContain(key);
  });
});

describe("local backend", () => {
  it("accepts an upload only for the signed key, type and size, and expires tokens", async () => {
    let now = 1_000_000;
    const storage = createLocalStorage({
      dir: await mkdtemp(join(tmpdir(), "hostel-")),
      secret,
      now: () => now,
    });
    const key = newStorageKey(ORG);
    const { fields } = await storage.presignUpload({
      key,
      contentType: "image/png",
      maxBytes: 10,
      expiresInSeconds: 60,
    });
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    expect(await storage.acceptUpload(`${fields.token}x`, "image/png", bytes)).toBeNull();
    expect(await storage.acceptUpload(fields.token!, "text/html", bytes)).toBeNull();
    expect(await storage.acceptUpload(fields.token!, "image/png", new Uint8Array(11))).toBeNull();
    expect(await storage.acceptUpload(fields.token!, "image/png", new Uint8Array())).toBeNull();
    expect(await storage.readHead(key, 8)).toEqual({ exists: false });

    expect(await storage.acceptUpload(fields.token!, "image/png", bytes)).toEqual({ key });
    expect(await storage.readHead(key, 8)).toMatchObject({ exists: true, sizeBytes: 8 });

    now += 61_000;
    expect(await storage.acceptUpload(fields.token!, "image/png", bytes)).toBeNull();
  });

  it("serves a download only with an unexpired download token, not an upload token", async () => {
    let now = 1_000_000;
    const storage = createLocalStorage({
      dir: await mkdtemp(join(tmpdir(), "hostel-")),
      secret,
      now: () => now,
    });
    const key = newStorageKey(ORG);
    const up = await storage.presignUpload({
      key,
      contentType: "application/pdf",
      maxBytes: 100,
      expiresInSeconds: 60,
    });
    await storage.acceptUpload(
      up.fields.token!,
      "application/pdf",
      new TextEncoder().encode("%PDF-1.4 x"),
    );
    const url = await storage.presignDownload({
      key,
      fileName: "id.pdf",
      contentType: "application/pdf",
      expiresInSeconds: 60,
    });
    const token = new URL(url, "http://x").searchParams.get("token")!;
    expect(await storage.serveDownload(up.fields.token!)).toBeNull();
    expect(await storage.serveDownload(token)).toMatchObject({ fileName: "id.pdf" });
    now += 61_000;
    expect(await storage.serveDownload(token)).toBeNull();
  });
});

describe("magic numbers", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  it("matches each allowed type and refuses HTML declared as an image", () => {
    expect(matchesContentType(new TextEncoder().encode("%PDF-1.7"), "application/pdf")).toBe(true);
    expect(matchesContentType(bytes(0xff, 0xd8, 0xff, 0xe0), "image/jpeg")).toBe(true);
    expect(
      matchesContentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), "image/png"),
    ).toBe(true);
    expect(matchesContentType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "), "image/webp")).toBe(
      true,
    );
    const html = new TextEncoder().encode("<html><script>alert(1)</script>");
    for (const type of ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const) {
      expect(matchesContentType(html, type)).toBe(false);
    }
  });
});

// subscriptions part 2: streamed writes and batch deletes (spec "Storage").
describe("streamed writes and batch deletes", () => {
  const key = () => newStorageKey(ORG);

  describe("local backend", () => {
    it("writes in chunks, appears at finish, and aborts without a trace", async () => {
      const dir = await mkdtemp(join(tmpdir(), "hostel-"));
      const storage = createLocalStorage({ dir, secret });
      const finished = key();
      const writer = await storage.writeObject(finished, "application/zip");
      await writer.write(new TextEncoder().encode("hello "));
      expect(await storage.readHead(finished, 4)).toEqual({ exists: false });
      await writer.write(new TextEncoder().encode("world"));
      expect(await writer.finish()).toEqual({ sizeBytes: 11 });
      expect(await readFile(join(dir, finished), "utf8")).toBe("hello world");

      const aborted = key();
      const second = await storage.writeObject(aborted, "application/zip");
      await second.write(new Uint8Array([1, 2, 3]));
      await second.abort();
      expect(await storage.readHead(aborted, 4)).toEqual({ exists: false });
      expect(await readdir(join(dir, "org", ORG))).toEqual([finished.split("/")[2]]);
      await expect(second.write(new Uint8Array([4]))).rejects.toThrow(/spent/);
    });

    it("deletes a batch and ignores a key that is not there", async () => {
      const dir = await mkdtemp(join(tmpdir(), "hostel-"));
      const storage = createLocalStorage({ dir, secret });
      const a = key();
      const b = key();
      for (const k of [a, b]) {
        const writer = await storage.writeObject(k, "application/zip");
        await writer.write(new Uint8Array([1]));
        await writer.finish();
      }
      await storage.deleteObjects([a, b, key()]);
      expect(await storage.readHead(a, 1)).toEqual({ exists: false });
      expect(await storage.readHead(b, 1)).toEqual({ exists: false });
      await expect(stat(join(dir, a))).rejects.toThrow();
    });

    it("refuses a write that is not a storage key", async () => {
      const storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-")), secret });
      await expect(storage.writeObject("../x", "application/zip")).rejects.toThrow(/storage key/);
    });
  });

  describe("S3 backend (commands recorded, never sent)", () => {
    type Sent = { name: string; input: Record<string, unknown> };
    function fakeS3(failOn?: string) {
      const sent: Sent[] = [];
      const client = new S3Client({
        region: "ap-south-1",
        credentials: { accessKeyId: "AKIAFAKEFAKEFAKEFAKE", secretAccessKey: "fake-secret" },
      });
      client.send = (async (command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) => {
        sent.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === failOn) throw new Error("boom");
        if (command.constructor.name === "CreateMultipartUploadCommand") return { UploadId: "u1" };
        if (command.constructor.name === "UploadPartCommand") {
          return { ETag: `etag-${String(command.input.PartNumber)}` };
        }
        return {};
      }) as unknown as typeof client.send;
      return {
        sent,
        storage: createS3Storage({ bucket: "hostel-docs-1", region: "ap-south-1", client }),
      };
    }
    const MB = 1024 * 1024;

    it("uploads in 8 MB parts and completes with every part", async () => {
      const { sent, storage } = fakeS3();
      const writer = await storage.writeObject(key(), "application/zip");
      await writer.write(new Uint8Array(5 * MB));
      await writer.write(new Uint8Array(13 * MB));
      expect(await writer.finish()).toEqual({ sizeBytes: 18 * MB });
      const sizes = sent
        .filter((c) => c.name === "UploadPartCommand")
        .map((c) => (c.input.Body as Buffer).length);
      expect(sizes).toEqual([8 * MB, 8 * MB, 2 * MB]);
      const complete = sent.find((c) => c.name === "CompleteMultipartUploadCommand")!;
      expect(complete.input.MultipartUpload).toEqual({
        Parts: [
          { ETag: "etag-1", PartNumber: 1 },
          { ETag: "etag-2", PartNumber: 2 },
          { ETag: "etag-3", PartNumber: 3 },
        ],
      });
      expect(sent.some((c) => c.name === "AbortMultipartUploadCommand")).toBe(false);
    });

    it("aborts the upload when a part fails, and on request", async () => {
      const failing = fakeS3("UploadPartCommand");
      const writer = await failing.storage.writeObject(key(), "application/zip");
      await expect(writer.write(new Uint8Array(9 * MB))).rejects.toThrow("boom");
      expect(failing.sent.map((c) => c.name)).toContain("AbortMultipartUploadCommand");

      const calm = fakeS3();
      const second = await calm.storage.writeObject(key(), "application/zip");
      await second.write(new Uint8Array(10));
      await second.abort();
      expect(calm.sent.map((c) => c.name)).toEqual([
        "CreateMultipartUploadCommand",
        "AbortMultipartUploadCommand",
      ]);
      expect(calm.sent.some((c) => c.name === "CompleteMultipartUploadCommand")).toBe(false);
    });

    it("deletes in batches of 1,000 keys", async () => {
      const { sent, storage } = fakeS3();
      await storage.deleteObjects(Array.from({ length: 2500 }, () => key()));
      const batches = sent.filter((c) => c.name === "DeleteObjectsCommand");
      expect(batches.map((c) => (c.input.Delete as { Objects: unknown[] }).Objects.length)).toEqual(
        [1000, 1000, 500],
      );
      await storage.deleteObjects([]);
      expect(sent.filter((c) => c.name === "DeleteObjectsCommand")).toHaveLength(3);
    });
  });
});

// billing
describe("putObject (billing-06: files the app makes itself, such as invoice PDFs)", () => {
  const body = new TextEncoder().encode("%PDF-1.7 test");

  it("local: stores under a storage key, replaces what is there and leaves no temporary file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hostel-"));
    const storage = createLocalStorage({ dir, secret });
    const key = newStorageKey(ORG);
    await storage.putObject({ key, body, contentType: "application/pdf" });
    expect(await storage.readHead(key, 8)).toMatchObject({ exists: true, sizeBytes: body.length });
    // Two writers of the same key (a race on a first download) leave one object of one content.
    await Promise.all([
      storage.putObject({ key, body, contentType: "application/pdf" }),
      storage.putObject({ key, body, contentType: "application/pdf" }),
    ]);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(join(dir, "org", ORG))).toEqual([key.split("/")[2]]);
    const url = await storage.presignDownload({
      key,
      fileName: "INV-000001.pdf",
      contentType: "application/pdf",
      expiresInSeconds: 60,
    });
    const served = await storage.serveDownload(new URL(url, "http://x").searchParams.get("token")!);
    expect(new TextDecoder().decode(served!.bytes)).toBe("%PDF-1.7 test");
    expect(served!.fileName).toBe("INV-000001.pdf");
  });

  it("local: refuses a key that is not org/<orgId>/<uuid>", async () => {
    const storage = createLocalStorage({ dir: await mkdtemp(join(tmpdir(), "hostel-")), secret });
    for (const key of ["org/x/../../etc/passwd", "../outside", `${newStorageKey(ORG)}.pdf`]) {
      await expect(
        storage.putObject({ key, body, contentType: "application/pdf" }),
      ).rejects.toThrow();
    }
  });

  it("s3: sends one PutObject to the bucket with the key, the bytes and the content type", async () => {
    const sent: { input: Record<string, unknown> }[] = [];
    const client = {
      send: async (command: { input: Record<string, unknown> }) => {
        sent.push(command);
        return {};
      },
    } as unknown as S3Client;
    const storage = createS3Storage({ bucket: "hostel-docs-1", region: "ap-south-1", client });
    const key = newStorageKey(ORG);
    await storage.putObject({ key, body, contentType: "application/pdf" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.input).toEqual({
      Bucket: "hostel-docs-1",
      Key: key,
      Body: body,
      ContentType: "application/pdf",
    });
  });
});
