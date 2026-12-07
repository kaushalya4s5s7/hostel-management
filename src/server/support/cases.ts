import "server-only";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { systemClock, type Clock } from "../adapters/clock";
import { recordAudit } from "../audit/record";
import { db, type Database } from "../db/client";
import {
  organizations,
  supportCases,
  supportMessages,
  user,
  SUPPORT_CASE_STATUS_VALUES,
} from "../db/schema";
import { withTenant, type Transaction } from "../db/tenant";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";
import { authorizePlatform, platformActorRole, type PlatformCtx } from "../identity/platform";

/*
 * Support cases (F17.2). The organisation side (`support.open`: owner and admin; a read-kind
 * permission, so a read-only organisation can still ask for help) works inside its own tenant.
 * The platform side (`support.case`) reaches a case only through the target organisation's own
 * `withTenant`, never around RLS. Messages are plain text of at most 5,000 characters and are
 * audited without their body: the body lives in the case.
 */

export interface SupportDeps {
  database?: Database;
  clock?: Clock;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "We couldn't find that.";
const MAX_BODY = 5000;

function notFound(): never {
  throw new AppError("NOT_FOUND", NOT_FOUND);
}

const idField = z.string().max(64);
const bodyField = z
  .string({ error: "Write a message." })
  .trim()
  .min(1, "Write a message.")
  .max(MAX_BODY, `Use at most ${MAX_BODY} characters.`);
const subjectField = z
  .string({ error: "Enter a subject." })
  .trim()
  .min(1, "Enter a subject.")
  .max(150, "Use at most 150 characters.");

export type CaseStatus = (typeof SUPPORT_CASE_STATUS_VALUES)[number];

export interface CaseSummary {
  id: string;
  subject: string;
  status: CaseStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface CaseMessage {
  id: string;
  authorName: string;
  authorKind: "customer" | "platform";
  body: string;
  createdAt: Date;
}

export interface CaseDetail extends CaseSummary {
  messages: CaseMessage[];
}

async function loadDetail(tx: Transaction, caseId: string): Promise<CaseDetail> {
  if (!UUID.test(caseId)) notFound();
  const [row] = await tx
    .select({
      id: supportCases.id,
      subject: supportCases.subject,
      status: supportCases.status,
      createdAt: supportCases.createdAt,
      updatedAt: supportCases.updatedAt,
    })
    .from(supportCases)
    .where(eq(supportCases.id, caseId));
  if (!row) notFound();
  const messages = await tx
    .select({
      id: supportMessages.id,
      authorName: user.name,
      authorKind: supportMessages.authorKind,
      body: supportMessages.body,
      createdAt: supportMessages.createdAt,
    })
    .from(supportMessages)
    .innerJoin(user, eq(user.id, supportMessages.authorUserId))
    .where(eq(supportMessages.caseId, caseId))
    .orderBy(asc(supportMessages.createdAt), asc(supportMessages.id));
  return { ...row, messages };
}

async function lockCase(tx: Transaction, caseId: string) {
  if (!UUID.test(caseId)) notFound();
  const [row] = await tx
    .select({ id: supportCases.id, status: supportCases.status })
    .from(supportCases)
    .where(eq(supportCases.id, caseId))
    .for("update");
  if (!row) notFound();
  return row;
}

/* ---------- organisation side ---------- */

export const openCaseSchema = z.strictObject({ subject: subjectField, message: bodyField });

/** An owner or admin opens a case with a first message. Audited `support.case_opened`. */
export async function openCase(
  ctx: AuthzCtx & { userId: string },
  rawInput: z.input<typeof openCaseSchema>,
  deps: SupportDeps = {},
): Promise<{ caseId: string }> {
  authorize(ctx, "support.open");
  const input = openCaseSchema.parse(rawInput);
  return withTenant(
    ctx,
    async (tx) => {
      const [created] = await tx
        .insert(supportCases)
        .values({ orgId: ctx.orgId, subject: input.subject, openedBy: ctx.userId })
        .returning({ id: supportCases.id });
      const [message] = await tx
        .insert(supportMessages)
        .values({
          orgId: ctx.orgId,
          caseId: created!.id,
          authorUserId: ctx.userId,
          authorKind: "customer",
          body: input.message,
        })
        .returning({ id: supportMessages.id });
      await recordAudit(tx, {
        orgId: ctx.orgId,
        actor: { userId: ctx.userId, role: ctx.role },
        action: "support.case_opened",
        entity: { type: "support_case", id: created!.id },
        // The subject is the case's title; the message body stays in the case.
        after: { subject: input.subject, status: "open", firstMessageId: message!.id },
      });
      return { caseId: created!.id };
    },
    deps.database ?? db(),
  );
}

/** The organisation's cases, most recently active first. */
export async function listCases(ctx: AuthzCtx, deps: SupportDeps = {}): Promise<CaseSummary[]> {
  authorize(ctx, "support.open");
  return withTenant(
    ctx,
    (tx) =>
      tx
        .select({
          id: supportCases.id,
          subject: supportCases.subject,
          status: supportCases.status,
          createdAt: supportCases.createdAt,
          updatedAt: supportCases.updatedAt,
        })
        .from(supportCases)
        .orderBy(desc(supportCases.updatedAt), desc(supportCases.id)),
    deps.database ?? db(),
  );
}

export const caseIdSchema = z.strictObject({ caseId: idField });

/** A case with its thread. Another organisation's case → NOT_FOUND. */
export async function getCase(
  ctx: AuthzCtx,
  rawInput: z.input<typeof caseIdSchema>,
  deps: SupportDeps = {},
): Promise<CaseDetail> {
  authorize(ctx, "support.open");
  const input = caseIdSchema.parse(rawInput);
  return withTenant(ctx, (tx) => loadDetail(tx, input.caseId), deps.database ?? db());
}

export const replySchema = z.strictObject({ caseId: idField, body: bodyField });

/** The customer's reply; a resolved case is reopened. Audited `support.message_posted`. */
export async function replyToCase(
  ctx: AuthzCtx,
  rawInput: z.input<typeof replySchema>,
  deps: SupportDeps = {},
): Promise<{ messageId: string }> {
  authorize(ctx, "support.open");
  const input = replySchema.parse(rawInput);
  return withTenant(
    ctx,
    (tx) =>
      postMessage(tx, {
        orgId: ctx.orgId,
        caseId: input.caseId,
        actor: { userId: ctx.userId, role: ctx.role },
        kind: "customer",
        body: input.body,
        clock: deps.clock ?? systemClock,
      }),
    deps.database ?? db(),
  );
}

async function postMessage(
  tx: Transaction,
  input: {
    orgId: string;
    caseId: string;
    actor: { userId: string; role: string };
    kind: "customer" | "platform";
    body: string;
    clock: Clock;
  },
): Promise<{ messageId: string }> {
  const current = await lockCase(tx, input.caseId);
  const [message] = await tx
    .insert(supportMessages)
    .values({
      orgId: input.orgId,
      caseId: input.caseId,
      authorUserId: input.actor.userId,
      authorKind: input.kind,
      body: input.body,
    })
    .returning({ id: supportMessages.id });
  const status: CaseStatus = input.kind === "customer" ? "open" : "waiting_on_customer";
  await tx
    .update(supportCases)
    .set({ status, updatedAt: input.clock.now() })
    .where(eq(supportCases.id, input.caseId));
  await recordAudit(tx, {
    orgId: input.orgId,
    actor: input.actor,
    action: "support.message_posted",
    entity: { type: "support_case", id: input.caseId },
    // Never the body: it lives in the case.
    before: { status: current.status },
    after: { status, messageId: message!.id, length: input.body.length },
  });
  return { messageId: message!.id };
}

/* ---------- platform side ---------- */

export interface PlatformCaseRow extends CaseSummary {
  orgId: string;
  orgName: string;
  orgSlug: string;
}

export const platformListSchema = z.strictObject({
  status: z.enum(SUPPORT_CASE_STATUS_VALUES).optional(),
});

const BATCH = 50;
const LIST_LIMIT = 100;

/**
 * Every organisation's cases for the platform team, newest activity first within each
 * organisation. Each organisation is read under its own `withTenant`, in batches, until
 * `LIST_LIMIT` cases are collected (TD40: this is linear in organisations).
 */
export async function listPlatformCases(
  ctx: PlatformCtx,
  rawInput: z.input<typeof platformListSchema> = {},
  deps: SupportDeps = {},
): Promise<PlatformCaseRow[]> {
  authorizePlatform(ctx, "support.case");
  const input = platformListSchema.parse(rawInput);
  const database = deps.database ?? db();
  const rows: PlatformCaseRow[] = [];
  for (let offset = 0; rows.length < LIST_LIMIT; offset += BATCH) {
    const orgs = await database
      .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
      .from(organizations)
      .orderBy(asc(organizations.name), asc(organizations.id))
      .limit(BATCH)
      .offset(offset);
    if (orgs.length === 0) break;
    for (const org of orgs) {
      const cases = await withTenant(
        { orgId: org.id },
        (tx) =>
          tx
            .select({
              id: supportCases.id,
              subject: supportCases.subject,
              status: supportCases.status,
              createdAt: supportCases.createdAt,
              updatedAt: supportCases.updatedAt,
            })
            .from(supportCases)
            .where(input.status ? eq(supportCases.status, input.status) : undefined)
            .orderBy(desc(supportCases.updatedAt)),
        database,
      );
      for (const row of cases) {
        rows.push({ ...row, orgId: org.id, orgName: org.name, orgSlug: org.slug });
      }
    }
  }
  return rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, LIST_LIMIT);
}

const platformCaseSchema = z.strictObject({ orgId: idField, caseId: idField });

async function inTargetTenant<T>(
  ctx: PlatformCtx,
  orgId: string,
  deps: SupportDeps,
  run: (tx: Transaction) => Promise<T>,
): Promise<T> {
  authorizePlatform(ctx, "support.case");
  if (!UUID.test(orgId)) notFound();
  return withTenant({ orgId }, run, deps.database ?? db());
}

/** One case with its thread, for the platform team. Unknown organisation or case → NOT_FOUND. */
export async function getPlatformCase(
  ctx: PlatformCtx,
  rawInput: z.input<typeof platformCaseSchema>,
  deps: SupportDeps = {},
): Promise<CaseDetail & { orgName: string }> {
  const input = platformCaseSchema.parse(rawInput);
  const detail = await inTargetTenant(ctx, input.orgId, deps, (tx) => loadDetail(tx, input.caseId));
  const [org] = await (deps.database ?? db())
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  return { ...detail, orgName: org?.name ?? "" };
}

export const platformReplySchema = z.strictObject({
  orgId: idField,
  caseId: idField,
  body: bodyField,
});

/** A platform reply; the case waits on the customer. Audited in the organisation. */
export async function platformReply(
  ctx: PlatformCtx,
  rawInput: z.input<typeof platformReplySchema>,
  deps: SupportDeps = {},
): Promise<{ messageId: string }> {
  const input = platformReplySchema.parse(rawInput);
  return inTargetTenant(ctx, input.orgId, deps, (tx) =>
    postMessage(tx, {
      orgId: input.orgId,
      caseId: input.caseId,
      actor: { userId: ctx.userId, role: platformActorRole(ctx) },
      kind: "platform",
      body: input.body,
      clock: deps.clock ?? systemClock,
    }),
  );
}

export const setCaseStatusSchema = z.strictObject({
  orgId: idField,
  caseId: idField,
  status: z.enum(SUPPORT_CASE_STATUS_VALUES, { error: "Choose a status." }),
});

/** Sets the case's status (`open`, `waiting_on_customer`, `resolved`). Audited. */
export async function setCaseStatus(
  ctx: PlatformCtx,
  rawInput: z.input<typeof setCaseStatusSchema>,
  deps: SupportDeps = {},
): Promise<{ status: CaseStatus }> {
  const input = setCaseStatusSchema.parse(rawInput);
  return inTargetTenant(ctx, input.orgId, deps, async (tx) => {
    const current = await lockCase(tx, input.caseId);
    await tx
      .update(supportCases)
      .set({ status: input.status, updatedAt: (deps.clock ?? systemClock).now() })
      .where(eq(supportCases.id, input.caseId));
    await recordAudit(tx, {
      orgId: input.orgId,
      actor: { userId: ctx.userId, role: platformActorRole(ctx) },
      action: "support.case_status_set",
      entity: { type: "support_case", id: input.caseId },
      before: { status: current.status },
      after: { status: input.status },
    });
    return { status: input.status };
  });
}
