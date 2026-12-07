import { describe, expect, it } from "vitest";
import {
  TASK_STATUSES,
  TICKET_CATEGORIES,
  TICKET_EVENT_TYPES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TEAMS,
} from "@/lib/maintenance";
import {
  TASK_STATUS_VALUES,
  TICKET_CATEGORY_VALUES,
  TICKET_EVENT_TYPE_VALUES,
  TICKET_PRIORITY_VALUES,
  TICKET_STATUS_VALUES,
  TICKET_TEAM_VALUES,
} from "../db/schema";

// AC1: the words a check constraint allows are the words the code uses.
describe("maintenance value lists", () => {
  it("match the schema's check constraints", () => {
    expect([...TICKET_CATEGORIES]).toEqual([...TICKET_CATEGORY_VALUES]);
    expect([...TICKET_PRIORITIES]).toEqual([...TICKET_PRIORITY_VALUES]);
    expect([...TICKET_STATUSES]).toEqual([...TICKET_STATUS_VALUES]);
    expect([...TICKET_TEAMS]).toEqual([...TICKET_TEAM_VALUES]);
    expect([...TICKET_EVENT_TYPES]).toEqual([...TICKET_EVENT_TYPE_VALUES]);
    expect([...TASK_STATUSES]).toEqual([...TASK_STATUS_VALUES]);
  });
});
