import { SignUp } from "@clerk/tanstack-react-start";
import { useRouterState } from "@tanstack/react-router";
import { authAppearance } from "./-appearance";

export default function SignUpPage() {
  const search = useRouterState({
    select: (state) => state.location.searchStr,
  });
  const redirectUrl = new URLSearchParams(search).get("redirect_url");

  return <SignUp fallbackRedirectUrl={redirectUrl || "/dashboard"} appearance={authAppearance} />;
}
