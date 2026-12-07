import { describe, expect, it } from "vitest";
import { NOTIFICATION_KINDS } from "@/lib/notifications";
import { NOTIFICATION_KIND_VALUES } from "../db/schema";

describe("communications value lists", () => {
  it("keeps the schema's check lists equal to src/lib/notifications.ts", () => {
    expect([...NOTIFICATION_KINDS]).toEqual([...NOTIFICATION_KIND_VALUES]);
  });
});
