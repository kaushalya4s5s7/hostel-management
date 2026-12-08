import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Terms of use",
  description: "The rules for using Jostel as an owner, a member of staff or a resident.",
};

/** `/terms` (review-round-1 AC8): public, static, and true to what the product does. */
export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of use"
      intro="These are the rules for using Jostel, whether you run a hostel, work in one or live in one. By creating an account or signing in you agree to them."
      other={{ href: "/privacy", label: "Privacy policy" }}
    >
      <LegalSection title="What Jostel is">
        <p>
          Jostel is software for keeping a hostel&apos;s or PG&apos;s records: properties and beds,
          residents and stays, invoices and payments, deposits, maintenance and notices. Jostel is
          not the landlord and is not a party to the agreement between a hostel and its residents.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <ul>
          <li>Give a real email address that you control, and keep your password to yourself.</li>
          <li>Owners and admins must turn on two-step sign-in.</li>
          <li>
            You are responsible for what is done with your account. Tell your owner or your
            hostel&apos;s office at once if you think someone else has used it.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="If you run a hostel">
        <ul>
          <li>
            You decide what is recorded about your residents and staff, and you must have the right
            to record it and tell them about it.
          </li>
          <li>
            You are responsible for the accuracy of the rents, charges and deductions you enter.
          </li>
          <li>
            You give staff only the role they need, and remove people who no longer work for you.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="If you live in a hostel">
        <p>
          The portal shows what your hostel has recorded for you. If an invoice, a deduction or a
          settlement looks wrong, raise it with your hostel: the portal lets you dispute a
          settlement before it is approved.
        </p>
      </LegalSection>

      <LegalSection title="Money">
        <ul>
          <li>Amounts are in Indian rupees. Dates follow the property&apos;s time zone.</li>
          <li>
            An issued invoice is never edited. A mistake is corrected by an adjustment, which stays
            visible.
          </li>
          <li>
            Online payments are handled by a payment provider. In this release they run in the
            provider&apos;s test mode or as a simulation, and no real money moves.
          </li>
          <li>
            A deposit refund is recorded by the hostel after its approval. Jostel records the
            refund; the hostel pays it.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="What you must not do">
        <ul>
          <li>Try to see or change another organisation&apos;s or another resident&apos;s data.</li>
          <li>Upload files that are harmful or that you have no right to share.</li>
          <li>Overload the service, or probe it for weaknesses without permission.</li>
        </ul>
      </LegalSection>

      <LegalSection title="The demo">
        <p>
          The public demo is for trying the product. It is shared, it is erased and rebuilt every
          night, and nothing in it is a real resident, invoice or payment.
        </p>
      </LegalSection>

      <LegalSection title="Availability and changes">
        <p>
          Jostel is provided as it is, without a promise that it will always be available or free of
          faults. Plans, limits and these terms can change; the date at the top of this page says
          when they last did. An owner can export the organisation&apos;s data and close the account
          at any time.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
