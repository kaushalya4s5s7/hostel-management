import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { duesReminderText, smsHref, whatsAppHref } from "./reminder-links";

const text = duesReminderText({
  residentName: "Ananya Nair",
  orgName: "Demo Hostels",
  duesPaise: 1_250_050,
  portalUrl: "https://hostel.example/portal/payments",
});

/**
 * review-round-1 AC11: dues reminders on WhatsApp and SMS without a paid API. Staff send the
 * message from their own phone; the product only writes it and opens the app.
 */
describe("dues reminder links", () => {
  // AC11
  it("writes a message with the first name, the organisation, the dues and the portal", () => {
    expect(text).toBe(
      "Hi Ananya, this is Demo Hostels. Your dues are ₹12,500.50. " +
        "You can see the invoices and pay here: https://hostel.example/portal/payments",
    );
  });

  // AC11
  it("leaves the link out when the app has no public address", () => {
    expect(duesReminderText({ residentName: "Ravi", orgName: "A & B PG", duesPaise: 90_000 })).toBe(
      "Hi Ravi, this is A & B PG. Your dues are ₹900.00.",
    );
  });

  // AC11: wa.me takes the number as digits only, country code first, and the text encoded.
  it("builds a wa.me link from an E.164 phone", () => {
    const href = whatsAppHref("+919876543210", text);
    expect(href).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(new URL(href!).searchParams.get("text")).toBe(text);
    expect(href).not.toContain(" ");
  });

  // AC11
  it("builds an sms: link that keeps the plus sign", () => {
    const href = smsHref("+919876543210", text);
    expect(href).toMatch(/^sms:\+919876543210\?&body=/);
    expect(decodeURIComponent(href!.split("body=")[1]!)).toBe(text);
  });

  // AC11: a number that is not E.164 gets no link (nothing is guessed).
  it("returns null for a phone that is not E.164", () => {
    for (const phone of ["9876543210", "+91 98765 43210", "", "+12", "tel:+919876543210"]) {
      expect(whatsAppHref(phone, text), phone).toBeNull();
      expect(smsHref(phone, text), phone).toBeNull();
    }
  });

  // AC11: only where the full phone is already shown, to roles that see dues.
  it("is offered on the resident page to holders of ledger.view", () => {
    const page = readFileSync("src/app/o/[orgSlug]/residents/[residentId]/page.tsx", "utf8");
    expect(page).toMatch(/roleAllows\(ctx\.role, "ledger\.view"\) \? \(\s*<DuesReminderLinks/);
  });
});
