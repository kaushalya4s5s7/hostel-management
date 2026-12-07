/*
 * Private file storage (ADR-011). Two backends behind one interface: S3 in production, a local
 * folder in development and test. The bytes of a document never pass through a page or action:
 * the browser uploads with a presigned POST and downloads through a short-lived presigned GET.
 * A file name is never part of a storage key, so a key can't be guessed from a person's data.
 */

/** A presigned POST: the browser sends `fields` and the file (`file`, last) to `url`. */
export interface PresignedUpload {
  url: string;
  fields: Record<string, string>;
}

/** What a stored object looks like from the outside: its size and its first bytes. */
export type ObjectHead = { exists: false } | { exists: true; sizeBytes: number; head: Uint8Array };

/**
 * A whole object read into memory (bulk import). `body` is `null` when the object is larger than
 * the `maxBytes` asked for: nothing above the limit is ever loaded.
 */
export type ObjectBody =
  { exists: false } | { exists: true; sizeBytes: number; body: Uint8Array | null };

/**
 * A streamed write (the organisation export): `write` chunks in order, then `finish` to make
 * the object appear, or `abort` to leave nothing behind. After `finish` or `abort` the writer
 * is spent.
 */
export interface ObjectWriter {
  write(chunk: Uint8Array): Promise<void>;
  finish(): Promise<{ sizeBytes: number }>;
  abort(): Promise<void>;
}

export interface FileStorage {
  /** A POST limited to exactly `key`, `contentType` and 1 to `maxBytes` bytes. */
  presignUpload(input: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds: number;
  }): Promise<PresignedUpload>;
  /** A GET for `key` valid `expiresInSeconds`, served as an attachment under `fileName`. */
  presignDownload(input: {
    key: string;
    fileName: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<string>;
  /** The size and first `bytes` bytes of an object, read with a ranged GET. */
  readHead(key: string, bytes: number): Promise<ObjectHead>;
  /**
   * Stores `body` under `key` (server-side, for files the app made itself, such as an invoice
   * PDF), replacing what is there. The bytes of a person's upload never come this way.
   */
  putObject(input: { key: string; body: Uint8Array; contentType: string }): Promise<void>;
  /**
   * Starts a streamed write of `key` (spec subscriptions-part-2). S3 uses a multipart upload in
   * 8 MB parts, so memory stays bounded; the object does not exist until `finish`.
   */
  writeObject(key: string, contentType: string): Promise<ObjectWriter>;
  /** Deletes a batch of keys. A key that doesn't exist is not an error. */
  deleteObjects(keys: readonly string[]): Promise<void>;
  /**
   * The whole object, if it is at most `maxBytes` (bulk import's parse and hash). An object
   * above the limit answers `body: null` with its size; a missing one `exists: false`.
   */
  getObject(key: string, maxBytes: number): Promise<ObjectBody>;
}
