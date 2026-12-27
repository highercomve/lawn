import { cn } from "@/lib/utils";

/** Why the last action failed, next to where it was started. */
export function FormError({ message, className }: { message: string | null; className?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className={cn("text-sm text-[#dc2626]", className)}>
      {message}
    </p>
  );
}
