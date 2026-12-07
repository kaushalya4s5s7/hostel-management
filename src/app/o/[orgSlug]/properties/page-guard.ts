import { forbidden, notFound } from "next/navigation";
import { AppError } from "@/server/errors";

/**
 * Runs a service read for a page: `NOT_FOUND` (another organisation's property, or one outside
 * the member's scope) renders the 404 page, `FORBIDDEN` the 403 page inside the shell.
 */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    if (error instanceof AppError && error.code === "FORBIDDEN") forbidden();
    throw error;
  }
}
