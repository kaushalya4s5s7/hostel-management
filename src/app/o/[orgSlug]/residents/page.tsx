import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { buttonVariants, Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  ONBOARDING_LABELS,
  ONBOARDING_STATUSES,
  VERIFICATION_LABELS,
  VERIFICATION_STATUSES,
} from "@/lib/residents";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listResidents } from "@/server/residents";
import { orNotFound } from "../properties/page-guard";

/** Maintenance has no `resident.view`: the section does not exist for them (AC2). */
async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "resident.view")) notFound();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/residents">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Residents" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring md:text-sm dark:bg-input/30";

type SearchParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
const oneOf = <T extends string>(value: string, list: readonly T[]): T | undefined =>
  list.find((item) => item === value);

function pageHref(base: string, params: SearchParams, page: number): string {
  const next = new URLSearchParams();
  for (const key of ["q", "onboarding", "verification"]) {
    const value = text(params[key]);
    if (value) next.set(key, value);
  }
  if (page > 1) next.set("page", String(page));
  const query = next.toString();
  return query ? `${base}?${query}` : base;
}

const VERIFICATION_VARIANT = {
  pending: "outline",
  verified: "secondary",
  rejected: "destructive",
} as const;

/**
 * Residents in the member's scope (F4.1): search by name, phone or email, filter by onboarding
 * and verification, 20 to a page. Plain GET links, so it works without JavaScript.
 */
export default async function ResidentsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/residents">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const pageNumber = Number(text(query.page));
  const list = await orNotFound(
    listResidents(ctx, {
      q: text(query.q) || undefined,
      onboarding: oneOf(text(query.onboarding), ONBOARDING_STATUSES),
      verification: oneOf(text(query.verification), VERIFICATION_STATUSES),
      page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : undefined,
    }),
  );
  const canManage = roleAllows(ctx.role, "resident.manage");
  const base = `/o/${ctx.orgSlug}/residents`;
  const filtered = Boolean(text(query.q) || text(query.onboarding) || text(query.verification));
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">Residents</h1>
          <p className="mt-2 text-muted-foreground">
            The people of {ctx.orgName}: profiles, documents and onboarding.
          </p>
        </div>
        {canManage ? (
          <Link href={`${base}/new`} className={buttonVariants()}>
            Add resident
          </Link>
        ) : null}
      </div>

      <form method="get" className="mt-8 grid gap-4 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
        <div className="flex flex-col gap-2">
          <Label htmlFor="q">Search</Label>
          <input
            id="q"
            name="q"
            type="search"
            defaultValue={text(query.q)}
            placeholder="Name, phone or email"
            className={SELECT_CLASS}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="onboarding">Onboarding</Label>
          <select
            id="onboarding"
            name="onboarding"
            defaultValue={text(query.onboarding)}
            className={SELECT_CLASS}
          >
            <option value="">All</option>
            {ONBOARDING_STATUSES.map((status) => (
              <option key={status} value={status}>
                {ONBOARDING_LABELS[status]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="verification">Verification</Label>
          <select
            id="verification"
            name="verification"
            defaultValue={text(query.verification)}
            className={SELECT_CLASS}
          >
            <option value="">All</option>
            {VERIFICATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {VERIFICATION_LABELS[status]}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>

      {list.residents.length === 0 ? (
        <section className="mt-10 rounded-lg border border-dashed p-8 text-center">
          <h2 className="font-heading text-xl font-semibold">
            {filtered
              ? "No residents match"
              : canManage
                ? "Add your first resident"
                : "No residents yet"}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {filtered
              ? "Try a different search or clear the filters."
              : canManage
                ? "A resident profile keeps contacts, identity documents and onboarding in one place."
                : "Residents appear here once the warden adds them."}
          </p>
          {filtered ? (
            <Link href={base} className={`${buttonVariants({ variant: "secondary" })} mt-5`}>
              Clear filters
            </Link>
          ) : canManage ? (
            <Link href={`${base}/new`} className={`${buttonVariants()} mt-5`}>
              Add resident
            </Link>
          ) : null}
        </section>
      ) : (
        <div className="mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Name
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Phone
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Property
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Onboarding
                </th>
                <th scope="col" className="py-2 font-medium">
                  Verification
                </th>
              </tr>
            </thead>
            <tbody>
              {list.residents.map((resident) => (
                <tr key={resident.id} className="border-b">
                  <td className="py-3 pr-4">
                    <Link href={`${base}/${resident.id}`} className={LINK_CLASS}>
                      {resident.fullName}
                    </Link>
                  </td>
                  <td className="py-3 pr-4 tabular-nums">{resident.phone}</td>
                  <td className="py-3 pr-4">{resident.preferredPropertyName ?? "—"}</td>
                  <td className="py-3 pr-4">{ONBOARDING_LABELS[resident.onboardingStatus]}</td>
                  <td className="py-3">
                    <Badge variant={VERIFICATION_VARIANT[resident.verificationStatus]}>
                      {VERIFICATION_LABELS[resident.verificationStatus]}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lastPage > 1 ? (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
          {list.page > 1 ? (
            <Link href={pageHref(base, query, list.page - 1)} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {list.page} of {lastPage} · {list.total} residents
          </span>
          {list.page < lastPage ? (
            <Link href={pageHref(base, query, list.page + 1)} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
