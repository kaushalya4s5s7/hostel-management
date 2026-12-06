import { describe, expect, it } from "vitest";
import {
  CODE_VALID_MINUTES,
  INVITATION_VALID_DAYS,
  resetCodeMail,
  staffInvitationMail,
  verificationCodeMail,
} from "./templates";

describe("mail templates", () => {
  // AC17
  it("verification code: kind, subject, the code and its expiry in text and HTML", () => {
    const mail = verificationCodeMail({ code: "482913" });
    expect(mail.kind).toBe("verification_code");
    expect(mail.subject).toMatch(/verification code/i);
    for (const body of [mail.text, mail.html ?? ""]) {
      expect(body).toContain("482913");
      expect(body).toContain(`${CODE_VALID_MINUTES} minutes`);
    }
  });

  // AC17
  it("reset code: kind, subject and the code in text and HTML", () => {
    const mail = resetCodeMail({ code: "105577" });
    expect(mail.kind).toBe("reset_code");
    expect(mail.subject).toMatch(/password reset code/i);
    expect(mail.text).toContain("105577");
    expect(mail.html).toContain("105577");
  });

  // AC17
  it("staff invitation: organisation, role, link and its expiry", () => {
    const link = "https://app.example/invite/abc123";
    const mail = staffInvitationMail({ organizationName: "Sunrise PG", role: "warden", link });
    expect(mail.kind).toBe("staff_invitation");
    expect(mail.subject).toContain("Sunrise PG");
    for (const body of [mail.text, mail.html ?? ""]) {
      expect(body).toContain(link);
      expect(body).toContain("warden");
      expect(body).toContain(`${INVITATION_VALID_DAYS} days`);
    }
  });

  // AC17: an organisation name is user input; the HTML part must not carry markup from it.
  it("escapes values in the HTML part", () => {
    const mail = staffInvitationMail({
      organizationName: `<script>alert("x")</script> & Co`,
      role: "admin",
      link: "https://app.example/invite/t",
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co");
    expect(mail.text).toContain(`<script>alert("x")</script> & Co`);
  });
});
