"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { SESSION_COOKIE } from "@/lib/auth-paths";
import { signInPath } from "@/lib/next-path";
import { AppError } from "@/server/errors";
import { accountSessionScope, currentSession, endSession } from "@/server/identity";

const PAGE = "/account/security";
const input = z.strictObject({ sessionId: z.string().min(1).max(200) });

/**
 * Ends one of the signed-in user's sessions (account security page). Ending the current one
 * signs this device out. A session that is already gone just disappears from the list. On a
 * shared demo account only the visitor's own session can be ended.
 */
export async function endSessionAction(formData: FormData): Promise<void> {
  const session = await currentSession();
  if (!session) redirect(signInPath(PAGE));
  const parsed = input.safeParse({ sessionId: formData.get("sessionId") });
  if (!parsed.success) return;
  try {
    const only = await accountSessionScope(session.user.id, session.session.id);
    await endSession(session.user.id, parsed.data.sessionId, {}, only);
  } catch (error) {
    if (!(error instanceof AppError && error.code === "NOT_FOUND")) throw error;
  }
  if (parsed.data.sessionId === session.session.id) {
    const jar = await cookies();
    jar.delete(SESSION_COOKIE);
    jar.delete(`__Secure-${SESSION_COOKIE}`);
    redirect("/sign-in?notice=signed-out");
  }
  revalidatePath(PAGE);
}
