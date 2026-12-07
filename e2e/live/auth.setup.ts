import { existsSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { ROLES, authFile } from "./support";

/**
 * One demo sign-in per role (at most six per run, inside the live site's per-address limits).
 * Every spec reuses these storage states. While developing the suite, set
 * `E2E_LIVE_REUSE_AUTH=1` to keep states younger than the demo session and sign in only for
 * the roles that have none.
 */
for (const { label, key, home } of ROLES) {
  setup(`demo sign-in as ${label}`, async ({ page }) => {
    if (process.env.E2E_LIVE_REUSE_AUTH && existsSync(authFile(key))) return;
    await page.goto("/sign-in");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: `Try the demo as ${label}` }).click();
    await expect(page).toHaveURL(home);
    await page.context().storageState({ path: authFile(key) });
  });
}
