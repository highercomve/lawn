import { ConvexError } from "convex/values";

/**
 * What to tell the person about a failed call. Only a ConvexError carries a
 * message meant for them; anything else is internal, so the fallback is shown.
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  const data: unknown = error instanceof ConvexError ? error.data : undefined;
  if (typeof data === "string" && data) return data;
  if (typeof data === "object" && data !== null && "message" in data) {
    if (typeof data.message === "string" && data.message) return data.message;
  }
  return fallback;
}
