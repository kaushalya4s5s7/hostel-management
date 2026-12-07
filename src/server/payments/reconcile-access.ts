import "server-only";
import { AppError } from "../errors";
import { authorize, type AuthzCtx } from "../identity/authorize";

/** Staff with `reconciliation.manage` (owner, accountant); anyone else is `FORBIDDEN`. */
export function requireReconciler(ctx: AuthzCtx): void {
  if (authorize(ctx, "reconciliation.manage") !== "all") {
    throw new AppError("FORBIDDEN", "Your role doesn't allow this.");
  }
}
