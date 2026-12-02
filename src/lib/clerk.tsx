import { ClerkProvider } from "@clerk/tanstack-react-start";
import type { ReactNode } from "react";

export function ClerkClientProvider({ children }: { children: ReactNode }) {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

  if (!publishableKey) {
    throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY");
  }

  // Clerk's styles go in the "clerk" CSS layer, ordered before Tailwind's
  // utilities in app.css, so the appearance classes on its components win.
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={{ cssLayerName: "clerk" }}>
      {children}
    </ClerkProvider>
  );
}
