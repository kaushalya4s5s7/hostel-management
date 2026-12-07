import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/brand/wordmark";
import { AuthHeading } from "@/components/auth/auth-heading";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { getPageMember, landingPath, type UserMembership } from "@/server/identity";

export const metadata: Metadata = { title: "Your organisations" };

const CHOICE =
  "flex min-h-11 items-center gap-4 rounded-panel border bg-card p-4 transition-colors duration-150 hover:border-primary/40 hover:bg-accent";

/** The first letter of the name in a mint circle. */
function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-11 shrink-0 items-center justify-center rounded-full bg-accent font-heading text-lg font-semibold text-accent-foreground"
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** One entry per organisation, with every staff role held there. */
function staffOrganizations(memberships: readonly UserMembership[]) {
  const byOrg = new Map<
    string,
    { slug: string; name: string; roles: string[]; closed: boolean; owner: boolean }
  >();
  for (const m of memberships) {
    if (m.role === "resident") continue;
    const entry = byOrg.get(m.orgSlug) ?? {
      slug: m.orgSlug,
      name: m.orgName,
      roles: [],
      closed: m.orgClosed === true,
      owner: false,
    };
    entry.roles.push(ORG_ROLE_LABELS[m.role]);
    if (m.role === "owner") entry.owner = true;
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
      className="mx-auto w-full max-w-xl flex-1 px-5 py-8 outline-none sm:px-6 sm:py-12"
    >
      <Wordmark />
      <div className="mt-12">
        <AuthHeading title="Your organisations" />
      </div>
      {organizations.length === 0 && !isResident ? (
        <p className="mt-3 text-muted-foreground">
          You don&apos;t belong to an organisation yet. Ask its owner or admin to invite you.
        </p>
      ) : (
        <>
          <p className="mt-2 text-base text-muted-foreground">Choose where to work.</p>
          <ul className="mt-8 flex flex-col gap-3">
            {organizations.map((org) => (
              <li key={org.slug}>
                {/* A closed organisation admits only its owners; for the others it is listed, not linked. */}
                {org.closed && !org.owner ? (
                  <div className={`${CHOICE} text-muted-foreground`}>
                    <Avatar name={org.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{org.name}</span>
                      <span className="text-sm">
                        Closed. Its owner can reopen it before its data is deleted.
                      </span>
                    </span>
                  </div>
                ) : (
                  <Link href={`/o/${org.slug}`} className={CHOICE}>
                    <Avatar name={org.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{org.name}</span>
                      <span className="text-sm text-muted-foreground">
                        {org.roles.join(", ")}
                        {org.closed ? " · Closed" : ""}
                      </span>
                    </span>
                  </Link>
                )}
              </li>
            ))}
            {isResident ? (
              <li>
                <Link href="/portal" className={CHOICE}>
                  <Avatar name="Resident portal" />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">Resident portal</span>
                    <span className="text-sm text-muted-foreground">
                      Your stay, dues and requests
                    </span>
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
