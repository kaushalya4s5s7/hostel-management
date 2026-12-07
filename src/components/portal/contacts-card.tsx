import { Clock, Mail, Phone, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

export interface ContactsCardProps {
  propertyName: string;
  address: string;
  officePhone: string | null;
  emergencyPhone: string | null;
  officeEmail: string | null;
  officeHours: string | null;
}

const linkClass =
  "inline-flex min-h-11 items-center break-all font-medium text-primary underline-offset-4 hover:underline";

/** One contact. A `dl` group may hold only `dt` and `dd`, so the icon sits inside the `dt`. */
function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="relative min-w-0 pl-8">
      <dt className="text-sm text-muted-foreground">
        <span aria-hidden="true" className="absolute top-3 left-0 text-primary [&_svg]:size-5">
          {icon}
        </span>
        {label}
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * A property's office contacts (resident-portal, [added] A142): the emergency phone first when
 * set, then phone, email and hours as `tel:` and `mailto:` links; the front-desk sentence when
 * the property has none.
 */
export function ContactsCard({
  propertyName,
  address,
  officePhone,
  emergencyPhone,
  officeEmail,
  officeHours,
}: ContactsCardProps) {
  const hasAny = Boolean(officePhone || emergencyPhone || officeEmail || officeHours);
  return (
    <section aria-labelledby="office-contacts" className="rounded-panel border bg-card p-5">
      <h2 id="office-contacts" className="font-heading text-xl font-semibold break-words">
        {propertyName}
      </h2>
      <p className="mt-1 text-sm break-words text-muted-foreground">{address}</p>
      {hasAny ? (
        <dl className="mt-4 flex flex-col gap-2">
          {emergencyPhone ? (
            <Row icon={<TriangleAlert />} label="Emergency phone">
              <a href={`tel:${emergencyPhone}`} className={linkClass}>
                {emergencyPhone}
              </a>
            </Row>
          ) : null}
          {officePhone ? (
            <Row icon={<Phone />} label="Office phone">
              <a href={`tel:${officePhone}`} className={linkClass}>
                {officePhone}
              </a>
            </Row>
          ) : null}
          {officeEmail ? (
            <Row icon={<Mail />} label="Office email">
              <a href={`mailto:${officeEmail}`} className={linkClass}>
                {officeEmail}
              </a>
            </Row>
          ) : null}
          {officeHours ? (
            <Row icon={<Clock />} label="Office hours">
              <span className="break-words">{officeHours}</span>
            </Row>
          ) : null}
        </dl>
      ) : (
        <p className="mt-4">Ask at the front desk of {propertyName}.</p>
      )}
    </section>
  );
}
