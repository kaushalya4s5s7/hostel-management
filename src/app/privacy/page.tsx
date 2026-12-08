import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What Jostel stores, why, who can see it and how long it is kept.",
};

/** `/privacy` (review-round-1 AC8): public, static, and true to what the product does. */
export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      intro="Jostel is a record of beds, residents, billing and maintenance for hostels and PGs. This page says what it stores, why, who can see it and how long it is kept."
      other={{ href: "/terms", label: "Terms of use" }}
    >
      <LegalSection title="Who is responsible for your data">
        <p>
          Each hostel or PG that uses Jostel has its own organisation in it. The organisation that
          runs your hostel decides what is recorded about you and is the one to ask about it. Jostel
          stores and processes that data for the organisation.
        </p>
      </LegalSection>

      <LegalSection title="What is stored">
        <ul>
          <li>
            <strong>Your account:</strong> name, email address, a hash of your password (never the
            password itself), the two-step sign-in secret if you turn it on, and your sessions.
          </li>
          <li>
            <strong>Resident records:</strong> name, phone number, emergency contact, the bed and
            dates of your stay, and the identity documents your hostel asks for.
          </li>
          <li>
            <strong>Money:</strong> invoices, payments, receipts, deposits and refunds. Jostel does
            not store card numbers, UPI ids or bank passwords.
          </li>
          <li>
            <strong>Requests and messages:</strong> complaints, maintenance tickets, notices and the
            emails sent to you.
          </li>
          <li>
            <strong>Activity:</strong> who changed what and when, kept as an audit record, and
            technical logs with a request id and your network address.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Why it is stored">
        <p>
          To run the hostel: to give you a bed, bill and collect rent, return your deposit, answer
          complaints and send you notices. It is not used for advertising and is not sold.
        </p>
      </LegalSection>

      <LegalSection title="Who can see it">
        <ul>
          <li>
            Staff of your own hostel, each within their role: a warden sees the residents of their
            property, an accountant sees the money, maintenance sees their tickets.
          </li>
          <li>You see your own records in the resident portal, and nobody else&apos;s.</li>
          <li>
            Another organisation never sees your data. This is enforced twice: in the application
            and by the database itself.
          </li>
          <li>
            Jostel&apos;s support staff can open an organisation only with a time-limited grant from
            its owner, and every such visit is recorded.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Where it is kept">
        <p>
          On Amazon Web Services in Mumbai, India. Connections are encrypted. Identity documents are
          kept in private storage and are opened only through links that expire.
        </p>
      </LegalSection>

      <LegalSection title="How long it is kept">
        <ul>
          <li>
            After you check out, you can still see your records for the period your hostel has set;
            then your access ends.
          </li>
          <li>
            Invoices, payments and the audit record are financial records and are kept while the
            organisation&apos;s account exists.
          </li>
          <li>
            When an owner closes the organisation&apos;s account, it can be reopened for 30 days.
            After that its files are deleted and personal details are removed; the financial records
            are kept without them.
          </li>
          <li>The public demo is erased and rebuilt every night.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Cookies">
        <p>
          Jostel sets one cookie to keep you signed in. Your light or dark theme is remembered in
          your browser. There are no advertising or tracking cookies and no third-party analytics.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <p>
          You can see and correct your profile in the portal. To correct or remove other records,
          ask your hostel&apos;s office: they hold the record and can change it. An owner can export
          the organisation&apos;s data and close its account at any time.
        </p>
      </LegalSection>

      <LegalSection title="The demo and test payments">
        <p>
          The demo organisation is public: anything you type into it can be read by other visitors
          until the nightly reset, so do not enter real personal details there. Online payments in
          the demo go through Razorpay in test mode and move no money.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
