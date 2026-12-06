import { describe, expect, it, vi } from "vitest";
import type { MailMessage } from "../mail";
import { createCodeSender } from "./auth";

describe("createCodeSender", () => {
  // AC3: the verification code goes out with the verification template and the configured
  // validity, the same OTP_VALID_MINUTES the plugin enforces.
  it("sends a verification code with the verification template", async () => {
    const send = vi.fn<(message: MailMessage) => Promise<boolean>>(async () => true);
    await createCodeSender(
      send,
      12,
    )({
      email: "owner@sunrise.example",
      code: "123456",
      purpose: "email-verification",
    });
    expect(send).toHaveBeenCalledOnce();
    const message = send.mock.calls[0]?.[0];
    expect(message).toMatchObject({ to: "owner@sunrise.example", kind: "verification_code" });
    expect(message?.text).toContain("123456");
    expect(message?.text).toContain("12 minutes");
  });

  // AC5 (used by ticket 03): reset codes use the reset template.
  it("sends a reset code with the reset template", async () => {
    const send = vi.fn<(message: MailMessage) => Promise<boolean>>(async () => true);
    await createCodeSender(
      send,
      10,
    )({
      email: "owner@sunrise.example",
      code: "654321",
      purpose: "forget-password",
    });
    expect(send.mock.calls[0]?.[0]).toMatchObject({ kind: "reset_code" });
  });

  // Spec: "SES unavailable: sign-up still succeeds".
  it("does not throw when the mail could not be sent", async () => {
    const send = vi.fn<(message: MailMessage) => Promise<boolean>>(async () => false);
    await expect(
      createCodeSender(send, 10)({ email: "a@b.in", code: "1", purpose: "email-verification" }),
    ).resolves.toBeUndefined();
  });
});
