import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { getPageMember, landingPath, type UserMembership } from "@/server/identity";

export const metadata: Metadata = { title: "Your organisations" };

/** One entry per organisation, with every staff role held there. */
function staffOrganizations(memberships: readonly UserMembership[]) {
  const byOrg = new Map<string, { slug: string; name: string; roles: string[] }>();
  for (const m of memberships) {
    if (m.role === "resident") continue;
    const entry = byOrg.get(m.orgSlug) ?? { slug: m.orgSlug, name: m.orgName, roles: [] };
    entry.roles.push(ORG_ROLE_LABELS[m.role]);
    byOrg.set(m.orgSlug, entry);
  }
  return [...byOrg.values()];
}

/**
 * Where a signed-in user starts (spec "Roles and routes"): a member of one organisation is
 * sent straight to it and a resident-only user to the portal; anyone else picks here.
 */
export default async function OrganizationsPage() {
  const { memberships } = await getPageMember();
  const landing = landingPath(memberships);
  if (landing !== "/orgs") redirect(landing);

  const organizations = staffOrganizations(memberships);
  const isResident = memberships.some((m) => m.role === "resident");
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-xl flex-1 px-4 py-10 outline-none sm:px-6 sm:py-16"
    >
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Your organisations</h1>
      {organizations.length === 0 && !isResident ? (
        <p className="mt-3 text-muted-foreground">
          You don&apos;t belong to an organisation yet. Ask its owner or admin to invite you.
        </p>
      ) : (
        <>
          <p className="mt-3 text-muted-foreground">Choose where to work.</p>
          <ul className="mt-8 flex flex-col gap-3">
            {organizations.map((org) => (
              <li key={org.slug}>
                <Link
                  href={`/o/${org.slug}`}
                  className="flex min-h-11 flex-col rounded-md border px-4 py-3 hover:bg-accent focus-visible:outline-2"
                >
                  <span className="font-medium">{org.name}</span>
                  <span className="text-sm text-muted-foreground">{org.roles.join(", ")}</span>
                </Link>
              </li>
            ))}
            {isResident ? (
              <li>
                <Link
                  href="/portal"
                  className="flex min-h-11 flex-col rounded-md border px-4 py-3 hover:bg-accent focus-visible:outline-2"
                >
                  <span className="font-medium">Resident portal</span>
                  <span className="text-sm text-muted-foreground">
                    Your stay, dues and requests
                  </span>
                </Link>
              </li>
            ) : null}
          </ul>
        </>
      )}
    </main>
  );
}
