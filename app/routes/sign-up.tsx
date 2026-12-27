import { createFileRoute } from "@tanstack/react-router";
import { ClerkClientProvider } from "@/lib/clerk";
import { STARTING_PRICE_USD, TRIAL_DAYS } from "@/lib/plans";
import { seoHead } from "@/lib/seo";
import { AuthShell } from "./auth/-layout";
import SignUpPage from "./auth/-sign-up";

export const Route = createFileRoute("/sign-up")({
  head: () =>
    seoHead({
      title: "Start your free trial",
      description: `Sign up for cutroom, video review for creative teams. ${TRIAL_DAYS} days free, no card needed. Then one flat team price from $${STARTING_PRICE_USD}/month, unlimited members.`,
      path: "/sign-up",
    }),
  validateSearch: (search: Record<string, unknown>): { redirect_url?: string } => ({
    redirect_url: typeof search.redirect_url === "string" ? search.redirect_url : undefined,
  }),
  component: SignUpRoute,
});

function SignUpRoute() {
  return (
    <ClerkClientProvider>
      <AuthShell>
        <SignUpPage />
      </AuthShell>
    </ClerkClientProvider>
  );
}
