import { describe, expect, it } from "vitest";
import {
  channelRule,
  deliveryErrorLabel,
  NOTIFICATION_CATALOGUE,
  NOTIFICATION_KINDS,
  PREFERENCE_KINDS,
} from "./notifications";

describe("the notification catalogue (communications-03)", () => {
  // AC9: the spec's table, pair by pair.
  it("marks essential and optional pairs as the spec says", () => {
    expect(channelRule("announcement", "in_app")).toBe("essential");
    expect(channelRule("announcement", "email")).toBe("optional");
    expect(channelRule("announcement_urgent", "in_app")).toBe("essential");
    expect(channelRule("announcement_urgent", "email")).toBe("essential");
    expect(channelRule("ticket_update", "in_app")).toBe("essential");
    expect(channelRule("ticket_update", "email")).toBe("not_offered");
    expect(channelRule("dues_reminder", "in_app")).toBe("essential");
    // Part 2: reminder email is optional, on by default.
    expect(channelRule("dues_reminder", "email")).toBe("optional");
  });

  // AC9: in-app is always essential.
  it("never lets in-app be turned off for any kind", () => {
    for (const kind of NOTIFICATION_KINDS) {
      expect(NOTIFICATION_CATALOGUE[kind].in_app).toBe("essential");
    }
  });

  // AC9: every essential channel carries the reason shown beside its disabled switch.
  it("gives every essential channel a reason, and lists every kind on the pages", () => {
    for (const kind of NOTIFICATION_KINDS) {
      for (const channel of ["in_app", "email"] as const) {
        if (channelRule(kind, channel) === "essential") {
          expect(NOTIFICATION_CATALOGUE[kind].reasons[channel]).toMatch(/^Required: /);
        }
      }
    }
    expect(PREFERENCE_KINDS).toEqual([
      "announcement",
      "announcement_urgent",
      "ticket_update",
      "dues_reminder",
    ]);
  });

  // AC8: reasons are plain language for codes, and never a provider message.
  it("labels delivery error codes in plain language", () => {
    expect(deliveryErrorLabel("MAIL_REJECTED")).toMatch(/refused/);
    expect(deliveryErrorLabel("MAIL_UNAVAILABLE")).toMatch(/unavailable/);
    expect(deliveryErrorLabel("SOMETHING_NEW")).toBe("Unknown reason");
    expect(deliveryErrorLabel(null)).toBe("Unknown reason");
  });
});
