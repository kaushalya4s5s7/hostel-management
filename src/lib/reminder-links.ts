import { formatPaise } from "./money";

const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * The dues reminder a member of staff sends from their own phone (review-round-1 AC11). The
 * product has no WhatsApp or SMS provider (TD10): it writes the message and opens the app; the
 * person presses send.
 */
export function duesReminderText(input: {
  residentName: string;
  orgName: string;
  duesPaise: number;
  /** The portal's payments page on the app's public address; left out when there is none. */
  portalUrl?: string;
}): string {
  const first = input.residentName.trim().split(/\s+/)[0] ?? "";
  const greeting = first ? `Hi ${first}, this` : "This";
  const base = `${greeting} is ${input.orgName}. Your dues are ${formatPaise(input.duesPaise)}.`;
  return input.portalUrl
    ? `${base} You can see the invoices and pay here: ${input.portalUrl}`
    : base;
}

/** `https://wa.me/<digits>?text=…` for an E.164 phone, or null when the phone is not E.164. */
export function whatsAppHref(phone: string, text: string): string | null {
  if (!E164.test(phone)) return null;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}`;
}

/** `sms:+<number>?&body=…` (the form both iOS and Android accept), or null when not E.164. */
export function smsHref(phone: string, text: string): string | null {
  if (!E164.test(phone)) return null;
  return `sms:${phone}?&body=${encodeURIComponent(text)}`;
}
