import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://app_rw:s3cr3t-pw@localhost:5432/hostel",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef-xyz",
};

/** The configuration keys of communications part 2 (R65: asserted here, not in env.test.ts). */
describe("communications part 2 configuration", () => {
  // AC1
  it("reads MAIL_DISPATCH_BATCH, 30 by default, a positive integer", () => {
    expect(parseEnv(valid).MAIL_DISPATCH_BATCH).toBe(30);
    expect(parseEnv({ ...valid, MAIL_DISPATCH_BATCH: "5" }).MAIL_DISPATCH_BATCH).toBe(5);
    for (const bad of ["0", "-1", "x", "1.5"]) {
      expect(() => parseEnv({ ...valid, MAIL_DISPATCH_BATCH: bad })).toThrow(/MAIL_DISPATCH_BATCH/);
    }
  });

  // AC5
  it("reads DUES_REMINDER_OFFSETS as 1 to 5 distinct days in -30..30, -3,0,3 by default", () => {
    expect(parseEnv(valid).DUES_REMINDER_OFFSETS).toEqual([-3, 0, 3]);
    expect(parseEnv({ ...valid, DUES_REMINDER_OFFSETS: "7, -7,0" }).DUES_REMINDER_OFFSETS).toEqual([
      -7, 0, 7,
    ]);
    for (const bad of ["x", "1,1", "-31", "31", "1,2,3,4,5,6", "1.5"]) {
      expect(() => parseEnv({ ...valid, DUES_REMINDER_OFFSETS: bad })).toThrow(
        /DUES_REMINDER_OFFSETS/,
      );
    }
  });

  // AC4
  it("reads DUES_REMINDER_HOUR_UTC from 0 to 23, 4 by default", () => {
    expect(parseEnv(valid).DUES_REMINDER_HOUR_UTC).toBe(4);
    expect(parseEnv({ ...valid, DUES_REMINDER_HOUR_UTC: "0" }).DUES_REMINDER_HOUR_UTC).toBe(0);
    expect(parseEnv({ ...valid, DUES_REMINDER_HOUR_UTC: "23" }).DUES_REMINDER_HOUR_UTC).toBe(23);
    for (const bad of ["24", "-1", "x", "04", "1.5"]) {
      expect(() => parseEnv({ ...valid, DUES_REMINDER_HOUR_UTC: bad })).toThrow(
        /DUES_REMINDER_HOUR_UTC/,
      );
    }
  });

  // AC5
  it("reads DUES_REMINDER_CATCH_UP_DAYS from 0 to 30, 2 by default", () => {
    expect(parseEnv(valid).DUES_REMINDER_CATCH_UP_DAYS).toBe(2);
    expect(
      parseEnv({ ...valid, DUES_REMINDER_CATCH_UP_DAYS: "0" }).DUES_REMINDER_CATCH_UP_DAYS,
    ).toBe(0);
    for (const bad of ["31", "-1", "x"]) {
      expect(() => parseEnv({ ...valid, DUES_REMINDER_CATCH_UP_DAYS: bad })).toThrow(
        /DUES_REMINDER_CATCH_UP_DAYS/,
      );
    }
  });

  // AC5
  it("reads DUES_REMINDER_CHUNK from 1 to 5000, 500 by default", () => {
    expect(parseEnv(valid).DUES_REMINDER_CHUNK).toBe(500);
    expect(parseEnv({ ...valid, DUES_REMINDER_CHUNK: "2" }).DUES_REMINDER_CHUNK).toBe(2);
    for (const bad of ["0", "5001", "x"]) {
      expect(() => parseEnv({ ...valid, DUES_REMINDER_CHUNK: bad })).toThrow(/DUES_REMINDER_CHUNK/);
    }
  });

  // AC11
  it("reads ANNOUNCEMENT_SCHEDULE_MAX_DAYS from 1 to 365, 30 by default", () => {
    expect(parseEnv(valid).ANNOUNCEMENT_SCHEDULE_MAX_DAYS).toBe(30);
    expect(
      parseEnv({ ...valid, ANNOUNCEMENT_SCHEDULE_MAX_DAYS: "7" }).ANNOUNCEMENT_SCHEDULE_MAX_DAYS,
    ).toBe(7);
    for (const bad of ["0", "366", "x"]) {
      expect(() => parseEnv({ ...valid, ANNOUNCEMENT_SCHEDULE_MAX_DAYS: bad })).toThrow(
        /ANNOUNCEMENT_SCHEDULE_MAX_DAYS/,
      );
    }
  });

  // AC13
  it("reads SES_CONFIGURATION_SET and SES_EVENTS_TOPIC_ARN, both optional", () => {
    const defaults = parseEnv(valid);
    expect(defaults.SES_CONFIGURATION_SET).toBeUndefined();
    expect(defaults.SES_EVENTS_TOPIC_ARN).toBeUndefined();
    const topic = "arn:aws:sns:ap-south-1:123456789012:hostel-mail-events";
    const set = parseEnv({
      ...valid,
      SES_CONFIGURATION_SET: "hostel-events",
      SES_EVENTS_TOPIC_ARN: topic,
    });
    expect([set.SES_CONFIGURATION_SET, set.SES_EVENTS_TOPIC_ARN]).toEqual(["hostel-events", topic]);
    expect(() => parseEnv({ ...valid, SES_CONFIGURATION_SET: "has space" })).toThrow(
      /SES_CONFIGURATION_SET/,
    );
    for (const bad of ["not-an-arn", "arn:aws:sns:ap-south-1:123:topic", "arn:aws:s3:::bucket"]) {
      expect(() => parseEnv({ ...valid, SES_EVENTS_TOPIC_ARN: bad })).toThrow(
        /SES_EVENTS_TOPIC_ARN/,
      );
    }
  });
});
