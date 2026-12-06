import { describe, expect, it } from "vitest";
import { MEMBERSHIP_STATUSES, ORG_ROLES, PLATFORM_ROLES } from "@/lib/roles";
import { MEMBERSHIP_STATUS_VALUES, ORG_ROLE_VALUES, PLATFORM_ROLE_VALUES } from "./schema";

describe("schema word lists", () => {
  // AC1/AC15: the check constraints allow exactly the roles and statuses the code uses.
  it("match src/lib/roles.ts", () => {
    expect(ORG_ROLE_VALUES).toEqual(ORG_ROLES);
    expect(PLATFORM_ROLE_VALUES).toEqual(PLATFORM_ROLES);
    expect(MEMBERSHIP_STATUS_VALUES).toEqual(MEMBERSHIP_STATUSES);
  });
});
