import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const capturedMailbox = vi.hoisted(() => vi.fn());
const mailboxAvailable = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/server/mail", () => ({ capturedMailbox, mailboxAvailable }));

const { default: DevMailboxPage, generateMetadata } = await import("./page");

describe("/dev/mailbox page", () => {
  beforeEach(() => {
    capturedMailbox.mockReset();
    mailboxAvailable.mockReset();
  });

  // AC17: in production the 404 must not reveal the page, so its title is behind the same check.
  it("generateMetadata calls notFound() when the mailbox is unavailable", async () => {
    mailboxAvailable.mockReturnValue(false);
    await expect(generateMetadata()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });

  // AC17
  it("generateMetadata titles the page and keeps it out of search indexes when available", async () => {
    mailboxAvailable.mockReturnValue(true);
    expect(await generateMetadata()).toEqual({ title: "Dev mailbox", robots: { index: false } });
  });

  // AC17: the service returns null in production; the page answers 404.
  it("calls notFound() when the mailbox is unavailable (APP_ENV=production)", async () => {
    capturedMailbox.mockResolvedValue(null);
    await expect(DevMailboxPage()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });

  // AC17: to, subject, body and time, in the order the service returns (newest first).
  it("lists captured mail with recipient, subject, body and time", async () => {
    capturedMailbox.mockResolvedValue([
      {
        id: "b",
        recipient: "new@x.example",
        subject: "Newer subject",
        kind: "reset_code",
        textBody: "Your code is 222222",
        htmlBody: null,
        createdAt: new Date("2026-12-06T10:00:00Z"),
      },
      {
        id: "a",
        recipient: "old@x.example",
        subject: "Older <b>subject</b>",
        kind: "verification_code",
        textBody: "Your code is 111111",
        htmlBody: "<p>ignored</p>",
        createdAt: new Date("2026-12-06T09:00:00Z"),
      },
    ]);
    const html = renderToStaticMarkup(await DevMailboxPage());
    expect(html.indexOf("Newer subject")).toBeLessThan(html.indexOf("Older"));
    expect(html).toContain("new@x.example");
    expect(html).toContain("Your code is 222222");
    expect(html).toContain('dateTime="2026-12-06T10:00:00.000Z"');
    // Text is escaped and the HTML part is not rendered.
    expect(html).toContain("Older &lt;b&gt;subject&lt;/b&gt;");
    expect(html).not.toContain("ignored");
  });

  // AC17
  it("says so when nothing has been captured", async () => {
    capturedMailbox.mockResolvedValue([]);
    expect(renderToStaticMarkup(await DevMailboxPage())).toContain("No mail captured yet.");
  });
});
