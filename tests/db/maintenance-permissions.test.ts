import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { managementNav } from "@/components/shell/nav-items";
import { createLocalStorage } from "@/server/files/local";
import { roleAllows } from "@/server/identity";
import { isWrite, PERMISSION_KIND, SUPPORT_VIEW_PERMISSIONS } from "@/server/identity/permissions";
import { listAssignees } from "@/server/maintenance/assignees";
import {
  authorizeTicketPhotoDownload,
  confirmTicketPhotoUpload,
  requestTicketPhotoUpload,
} from "@/server/maintenance/photos";
import { createTask, listTasks, updateTask } from "@/server/maintenance/tasks";
import { getTicket, listTickets } from "@/server/maintenance/tickets";
import {
  assignTicket,
  closeTicket,
  confirmResolution,
  reopenTicket,
  setTicketPriority,
  updateTicketStatus,
} from "@/server/maintenance/workflow";
import { codeOf, newStaff, pool } from "../support/inventory";
import {
  maintenanceDeps,
  newResidentAccount,
  newSite,
  raise,
  type Site,
} from "../support/maintenance";

/**
 * Permissions of maintenance (maintenance-05, AC13): the two new read permissions, an
 * accountant with no access, a read-only organisation (every view works, every write is
 * ORG_READ_ONLY) and a support operator under a grant (FORBIDDEN). The doc 03 matrix itself is
 * compared cell by cell in `authorize.test.ts`.
 */
afterAll(() => pool.end());

let storage: ReturnType<typeof createLocalStorage>;
let deps: typeof maintenanceDeps & { storage: typeof storage };
let site: Site;
let ticketId: string;
let documentId: string;
let taskId: string;
let warden: Awaited<ReturnType<typeof newStaff>>;
let plumber: Awaited<ReturnType<typeof newStaff>>;
let accountant: Awaited<ReturnType<typeof newStaff>>;
let resident: Awaited<ReturnType<typeof newResidentAccount>>;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

beforeAll(async () => {
  storage = createLocalStorage({
    dir: await mkdtemp(join(tmpdir(), "hostel-perms-")),
    secret: "test-only-secret-0123456789abcdef-permissions",
  });
  deps = { ...maintenanceDeps, storage };
  site = await newSite("perms");
  warden = await newStaff(site.org, "warden", "all");
  plumber = await newStaff(site.org, "maintenance", "all");
  accountant = await newStaff(site.org, "accountant", "all");
  resident = await newResidentAccount(site.org, site.p1, "Perms Resident");
  ticketId = (
    await raise(warden.ctx, { propertyId: site.p1, residentId: resident.residentId }, deps)
  ).ticketId;
  await assignTicket(
    warden.ctx,
    { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "open" },
    deps,
  );
  taskId = (
    await createTask(
      warden.ctx,
      {
        propertyId: site.p1,
        title: "Check the geyser",
        assigneeMembershipId: plumber.membershipId,
        dueOn: "2026-12-10",
        idempotencyKey: randomUUID(),
      },
      deps,
    )
  ).taskId;
  const upload = await requestTicketPhotoUpload(
    warden.ctx,
    { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: PNG.length },
    deps,
  );
  await storage.acceptUpload(upload.upload.fields.token!, "image/png", PNG);
  await confirmTicketPhotoUpload(warden.ctx, { documentId: upload.documentId }, deps);
  documentId = upload.documentId;
});

type Ctx = Parameters<typeof listTickets>[0];

/** Every ticket and task read, as the caller would make it. */
const reads = (ctx: Ctx) => ({
  listTickets: () => listTickets(ctx, { status: "all" }, deps),
  getTicket: () => getTicket(ctx, { ticketId }, deps),
  listTasks: () => listTasks(ctx, { status: "all" }, deps),
  photo: () => authorizeTicketPhotoDownload(ctx, documentId, deps),
});

/** Every ticket and task write, as the caller would make it. */
const writes = (ctx: Ctx) => ({
  createTicket: () => raise(ctx, { propertyId: site.p1 }, deps),
  assignTicket: () =>
    assignTicket(
      ctx,
      { ticketId, assigneeMembershipId: plumber.membershipId, fromStatus: "assigned" },
      deps,
    ),
  setTicketPriority: () => setTicketPriority(ctx, { ticketId, priority: "high" }, deps),
  updateTicketStatus: () =>
    updateTicketStatus(ctx, { ticketId, fromStatus: "assigned", action: "start" }, deps),
  closeTicket: () =>
    closeTicket(ctx, { ticketId, fromStatus: "assigned", reason: "duplicate" }, deps),
  confirmResolution: () => confirmResolution(ctx, { ticketId, fromStatus: "resolved" }, deps),
  reopenTicket: () => reopenTicket(ctx, { ticketId, fromStatus: "closed", reason: "Again" }, deps),
  requestPhoto: () =>
    requestTicketPhotoUpload(
      ctx,
      { ticketId, fileName: "a.png", contentType: "image/png", sizeBytes: 10 },
      deps,
    ),
  confirmPhoto: () => confirmTicketPhotoUpload(ctx, { documentId }, deps),
  createTask: () =>
    createTask(
      ctx,
      {
        propertyId: site.p1,
        title: "T",
        assigneeMembershipId: plumber.membershipId,
        dueOn: "2026-12-10",
        idempotencyKey: randomUUID(),
      },
      deps,
    ),
  updateTask: () => updateTask(ctx, { taskId, action: "done" }, deps),
  listAssignees: () => listAssignees(ctx, { propertyId: site.p1 }, deps),
});

describe("the new read permissions (AC13)", () => {
  // AC13
  it("classifies ticket.view and task.view as reads, never as support-visible", () => {
    expect(PERMISSION_KIND["ticket.view"]).toBe("read");
    expect(PERMISSION_KIND["task.view"]).toBe("read");
    expect(isWrite("ticket.manage")).toBe(true);
    expect(isWrite("task.manage")).toBe(true);
    expect(SUPPORT_VIEW_PERMISSIONS).not.toContain("ticket.view");
    expect(SUPPORT_VIEW_PERMISSIONS).not.toContain("task.view");
  });
});

describe("an accountant (AC13)", () => {
  // AC13
  it("has no Maintenance section and no page: the pages' guard is roleAllows", () => {
    const labels = managementNav("perms", (permission) => roleAllows("accountant", permission)).map(
      (item) => item.label,
    );
    expect(labels).not.toContain("Maintenance");
    expect(roleAllows("accountant", "ticket.view")).toBe(false);
    expect(roleAllows("accountant", "task.view")).toBe(false);
  });

  // AC13
  it("is refused FORBIDDEN by every read and every write", async () => {
    for (const [name, call] of Object.entries({
      ...reads(accountant.ctx),
      ...writes(accountant.ctx),
    })) {
      // The photo download hides every refusal as NOT_FOUND.
      expect(await codeOf(call()), name).toBe(name === "photo" ? "NOT_FOUND" : "FORBIDDEN");
    }
  });
});

describe("a read-only organisation (AC13)", () => {
  // AC13
  it("lets the queue, detail, My work, the portal complaints and the photo route work", async () => {
    for (const base of [warden.ctx, plumber.ctx, resident.ctx]) {
      const ctx: Ctx = { ...base, subscriptionStatus: "read_only" };
      expect(await codeOf(reads(ctx).listTickets()), `list as ${base.role}`).toBe("ok");
      expect(await codeOf(reads(ctx).getTicket()), `detail as ${base.role}`).toBe("ok");
      expect(await codeOf(reads(ctx).photo()), `photo as ${base.role}`).toBe("ok");
    }
    for (const base of [warden.ctx, plumber.ctx]) {
      const ctx: Ctx = { ...base, subscriptionStatus: "closed" };
      expect(await codeOf(reads(ctx).listTasks()), `tasks as ${base.role}`).toBe("ok");
    }
  });

  // AC13
  it("refuses every ticket and task write with ORG_READ_ONLY, for every role that holds the permission", async () => {
    for (const base of [warden.ctx, plumber.ctx, resident.ctx]) {
      const ctx: Ctx = { ...base, subscriptionStatus: "read_only" };
      for (const [name, call] of Object.entries(writes(ctx))) {
        // listAssignees is a read of the form's choices, behind ticket.manage: also refused.
        expect(await codeOf(call()), `${name} as ${base.role}`).toBe("ORG_READ_ONLY");
      }
    }
  });
});

describe("a support operator under a grant (AC13)", () => {
  // AC13
  it("can't open tickets or tasks, and can't write", async () => {
    const operator: Ctx = {
      ...warden.ctx,
      support: { until: new Date(Date.now() + 3_600_000), grantId: randomUUID() },
    } as Ctx;
    for (const [name, call] of Object.entries({ ...reads(operator), ...writes(operator) })) {
      expect(await codeOf(call()), name).toBe(name === "photo" ? "NOT_FOUND" : "FORBIDDEN");
    }
  });
});
