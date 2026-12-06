import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RDS_CA_BUNDLE } from "./rds-ca";
import { connectionOptions, pgCredentials, requiresVerifiedTls } from "./tls";

const RDS = "postgres://app_rw:s3cret@hostel-db.abc.ap-south-1.rds.amazonaws.com:5432/hostel";

describe("connectionOptions (AC18: sslmode=verify-full against RDS)", () => {
  // AC18
  it("leaves a URL without sslmode alone (local Docker database, no TLS)", () => {
    const url = "postgres://app_rw:x@127.0.0.1:5433/hostel_test";
    expect(connectionOptions(url)).toEqual({ connectionString: url });
  });

  // AC18
  it("turns sslmode=verify-full into a verified TLS config with the pinned RDS CAs", () => {
    const options = connectionOptions(`${RDS}?sslmode=verify-full&application_name=hostel`);
    expect(options.connectionString).toBe(`${RDS}?application_name=hostel`);
    expect(options.ssl).toEqual({ ca: RDS_CA_BUNDLE, rejectUnauthorized: true });
  });

  // AC18: pg treats require/prefer/verify-ca as aliases with different guarantees; only the
  // unambiguous mode is accepted, so nobody ends up unverified by accident.
  it.each(["require", "prefer", "allow", "verify-ca", "disable", "bogus"])(
    "refuses sslmode=%s, without echoing the URL",
    (mode) => {
      const call = () => connectionOptions(`${RDS}?sslmode=${mode}`);
      expect(call).toThrow(/sslmode must be verify-full/);
      expect(call).toThrow(
        expect.objectContaining({ message: expect.not.stringContaining("s3cret") }),
      );
    },
  );

  // AC18: a custom CA file stays the caller's responsibility (pg reads it).
  it("keeps an explicit sslrootcert for pg to read", () => {
    const url = `${RDS}?sslmode=verify-full&sslrootcert=/etc/ca.pem`;
    expect(connectionOptions(url)).toEqual({ connectionString: url });
  });
});

describe("requiresVerifiedTls", () => {
  it("is true only for sslmode=verify-full", () => {
    expect(requiresVerifiedTls(`${RDS}?sslmode=verify-full`)).toBe(true);
    expect(requiresVerifiedTls(`${RDS}?sslmode=require`)).toBe(false);
    expect(requiresVerifiedTls(RDS)).toBe(false);
    expect(requiresVerifiedTls("not a url")).toBe(false);
  });
});

describe("pgCredentials (drizzle-kit and scripts)", () => {
  // AC18: deploy-time migrations verify the server the same way the app does.
  it("splits the URL into fields and adds the TLS config", () => {
    expect(pgCredentials(`${RDS}?sslmode=verify-full`)).toEqual({
      host: "hostel-db.abc.ap-south-1.rds.amazonaws.com",
      port: 5432,
      user: "app_rw",
      password: "s3cret",
      database: "hostel",
      ssl: { ca: RDS_CA_BUNDLE, rejectUnauthorized: true },
    });
  });

  it("decodes percent-encoded credentials and defaults the port", () => {
    expect(pgCredentials("postgres://mi%40grator:p%2Fw@localhost/hostel")).toEqual({
      host: "localhost",
      port: 5432,
      user: "mi@grator",
      password: "p/w",
      database: "hostel",
    });
  });
});

describe("pinned RDS CA bundle", () => {
  const certificates = RDS_CA_BUNDLE.match(
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
  );

  it("holds the three ap-south-1 root CAs", () => {
    expect(certificates).toHaveLength(3);
    for (const pem of certificates ?? []) {
      const certificate = new X509Certificate(pem);
      expect(certificate.ca).toBe(true);
      expect(certificate.subject).toMatch(/CN=Amazon RDS ap-south-1 Root CA/);
    }
  });

  // Warns a year ahead, so the bundle is refreshed before connections start failing.
  it("has no certificate expiring within a year", () => {
    const inOneYear = Date.now() + 365 * 24 * 60 * 60 * 1000;
    for (const pem of certificates ?? []) {
      expect(new Date(new X509Certificate(pem).validTo).getTime()).toBeGreaterThan(inOneYear);
    }
  });
});
