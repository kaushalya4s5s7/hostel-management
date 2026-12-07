import AxeBuilder from "@axe-core/playwright";
import { test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";

export const SLUG = "demo-hostels";
export const ORG = `/o/${SLUG}`;

export const ROLES = [
  { key: "owner", label: "Owner", home: /\/o\/demo-hostels$/ },
  { key: "admin", label: "Admin", home: /\/o\/demo-hostels$/ },
  { key: "warden", label: "Warden", home: /\/o\/demo-hostels$/ },
  { key: "accountant", label: "Accountant", home: /\/o\/demo-hostels$/ },
  { key: "maintenance", label: "Maintenance", home: /\/o\/demo-hostels$/ },
  { key: "resident", label: "Resident", home: /\/portal$/ },
] as const;
export type RoleKey = (typeof ROLES)[number]["key"];

export const authFile = (key: RoleKey) => `e2e/live/.auth/${key}.json`;

/** A page signed in as `key` from its saved storage state (the setup project made it). */
export async function pageAs(
  browser: Browser,
  key: RoleKey,
  viewport?: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    storageState: authFile(key),
    baseURL: process.env.E2E_BASE_URL,
    ...(viewport ? { viewport } : {}),
  });
  const page = await context.newPage();
  return { context, page };
}

/** Unique within a run and across runs, so journeys can repeat in the same organisation. */
export const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target.join(" ")),
    }));
}

export const test = base;
export { expect } from "@playwright/test";
