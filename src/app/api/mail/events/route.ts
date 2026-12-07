import { connection } from "next/server";
import { handleMailEvents } from "@/server/communications/ses-events";
import { route } from "@/server/errors";

/**
 * `POST /api/mail/events` (ADR-027, doc 03 §3.4): SES bounce and complaint events through an SNS
 * HTTPS subscription. Verified by SNS signature and topic, not by a session; 404 while
 * `SES_EVENTS_TOPIC_ARN` is unset. Node runtime (never Edge). All the rules live in
 * `src/server/communications/ses-events.ts`.
 */
export const POST = route(async (request: Request) => {
  // Render per request: the answer depends on the configuration and the database.
  await connection();
  return handleMailEvents(request);
});

function notAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
