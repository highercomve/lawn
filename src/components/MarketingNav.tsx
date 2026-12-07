import { Link } from "@tanstack/react-router";
import { Logo } from "./Logo";

const primaryButton =
  "inline-flex items-center justify-center gap-2 border-2 border-[#1a1a1a] bg-[#2d5a2d] font-black tracking-wider text-[#f0f0e8] uppercase transition-colors hover:bg-[#3a6a3a] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1a1a1a]";

/**
 * The marketing site's nav, the same on the homepage and every other page.
 * The homepage passes `pricingHref="#pricing"` to scroll to its own pricing.
 */
export function MarketingNav({ pricingHref = "/pricing" }: { pricingHref?: string }) {
  return (
    <nav className="sticky top-0 z-50 border-b-2 border-[#1a1a1a] bg-[#f0f0e8] text-[#1a1a1a]">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 md:h-16 md:px-10">
        <Link to="/" aria-label="cutroom home">
          <Logo />
        </Link>
        <div className="flex items-center gap-4 text-xs font-bold tracking-widest uppercase md:gap-7 md:text-[13px]">
          {pricingHref.startsWith("#") ? (
            <a href={pricingHref} className="hidden underline-offset-4 hover:underline md:block">
              Pricing
            </a>
          ) : (
            <Link to="/pricing" className="hidden underline-offset-4 hover:underline md:block">
              Pricing
            </Link>
          )}
          <Link
            to="/compare/frameio"
            className="hidden underline-offset-4 hover:underline md:block"
          >
            Compare
          </Link>
          <Link to="/sign-in" className="py-3 underline-offset-4 hover:underline">
            Log in
          </Link>
          <Link
            to="/sign-up"
            className={`${primaryButton} px-3 py-2.5 text-xs shadow-[3px_3px_0px_0px_var(--shadow-color)] md:px-4 md:text-[13px] md:shadow-[4px_4px_0px_0px_var(--shadow-color)]`}
          >
            Start free trial
          </Link>
        </div>
      </div>
    </nav>
  );
}
