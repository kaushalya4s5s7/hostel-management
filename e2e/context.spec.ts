import { expect, test, type APIRequestContext } from "@playwright/test";
import { clientContext, signUpVerifiedOwner } from "./support/accounts";

/**
 * getCtx() through the real app (identity-and-access-04, AC8): landing, the organisation page
 * for its member, the same 404 for a non-member and an unknown slug, and sign-in redirects.
 * Each signed-in client gets its own context (and rate-limit bucket, see clientContext).
 */

/**
 * A 404 body with only what legitimately differs per request masked: the CSP nonce, the request
 * id and the slug itself. Nothing else is masked, so an organisation id (or any other value of
 * the organisation) leaking into the non-member 404 makes the two bodies differ.
 */
async function notFoundBody(request: APIRequestContext, slug: string): Promise<string> {
  const response = await request.get(`/o/${slug}`, { maxRedirects: 0 });
  expect(response.status()).toBe(404);
  // The per-request CSP nonce, wherever it appears (attributes and the RSC payload).
  const nonce = /'nonce-([^']+)'/.exec(response.headers()["content-security-policy"] ?? "")?.[1];
  expect(nonce).toBeTruthy();
  const requestId = response.headers()["x-request-id"];
  expect(requestId).toBeTruthy();
  return (await response.text())
    .replaceAll(nonce ?? "", "NONCE")
    .replaceAll(requestId ?? "", "REQUEST_ID")
    .replaceAll(slug, "SLUG");
}

function expectSignInRedirect(status: number, location: string | undefined, next: string) {
  expect([303, 307]).toContain(status);
  const url = new URL(location ?? "", "http://localhost");
  expect(url.pathname).toBe("/sign-in");
  expect(url.searchParams.get("next")).toBe(next);
}

// AC8 + landing: an owner of one organisation lands in it, as owner; a second organisation's
// slug is a 404 identical to an unknown one; the portal is not theirs.
test("an owner gets their organisation, and the same 404 for another one as for an unknown slug", async ({
  browser,
}) => {
  const asha = await clientContext(browser);
  const bob = await clientContext(browser);
  try {
    const other = await signUpVerifiedOwner(await bob.newPage(), "Bob");
    const page = await asha.newPage();
    const owner = await signUpVerifiedOwner(page, "Asha");

    // The management shell (ticket 05) names the organisation and the role in its header.
    const banner = page.getByRole("banner");
    await expect(banner.getByText(owner.orgName, { exact: true })).toBeVisible();
    await expect(banner.getByText("Role: Owner", { exact: true })).toBeVisible();
    await expect(page).toHaveTitle(new RegExp(owner.orgName));
    // /orgs sends a one-organisation user straight on.
    await page.goto("/orgs");
    await expect(page).toHaveURL(new RegExp(`/o/${owner.slug}$`));

    // AC8: not a member → the not-found page, naming nothing of the organisation.
    await page.goto(`/o/${other.slug}`);
    await expect(page).toHaveTitle("Page not found | Hostel Management");
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.getByText(other.orgName)).toHaveCount(0);

    const unknown = `no-such-org-${crypto.randomUUID().slice(0, 8)}`;
    const nonMember = await notFoundBody(asha.request, other.slug);
    expect(nonMember).not.toContain(other.orgName);
    expect(nonMember).toBe(await notFoundBody(asha.request, unknown));

    // The resident portal is for residents only.
    const portal = await page.goto("/portal");
    expect(portal?.status()).toBe(404);
    await expect(page).toHaveTitle("Page not found | Hostel Management");
  } finally {
    await asha.close();
    await bob.close();
  }
});

// AC8: no session → /sign-in?next=<path>, for organisation pages, the picker and the portal.
test("signed-out visits redirect to sign-in with the path as next", async ({ request }) => {
  const org = await request.get("/o/sunrise-pg?tab=beds", { maxRedirects: 0 });
  expectSignInRedirect(org.status(), org.headers()["location"], "/o/sunrise-pg?tab=beds");
  for (const path of ["/orgs", "/portal"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expectSignInRedirect(response.status(), response.headers()["location"], path);
  }
});
