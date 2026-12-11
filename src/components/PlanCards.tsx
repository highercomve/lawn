import { Link } from "@tanstack/react-router";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";

const INCLUDED = [
  "Unlimited members",
  "Unlimited projects",
  "Reviewers need no account",
  "Password and expiring share links",
  "A drive for each project's footage and files",
  "Desktop app for Windows, macOS and Linux",
];

export function PlanCards() {
  return (
    <div>
      <div className="mb-10 flex flex-col gap-3 md:mb-14 md:flex-row md:items-baseline md:justify-between md:gap-8">
        <p className="max-w-3xl text-base leading-relaxed text-[#1a1a1a] md:text-lg">
          Your first team gets {TRIAL_DAYS} days of Basic free, no card required. When the trial
          ends, choose a plan. Not for you after paying? Get a full refund within 14 days of your
          first payment.
        </p>
        <a
          href="https://devcrowd.it/#trust"
          className="shrink-0 text-sm font-bold underline underline-offset-4 hover:text-[#2d5a2d]"
        >
          How we handle your footage and payments →
        </a>
      </div>
      <div className="grid grid-cols-1 items-stretch gap-6 md:gap-8 lg:grid-cols-3">
        {PLANS.map((plan) => {
          const featured = plan.id === "pro";
          return (
            <div
              key={plan.id}
              className={`flex flex-col border-2 border-[#1a1a1a] p-6 shadow-[8px_8px_0px_0px_var(--shadow-color)] md:p-8 ${
                featured ? "bg-[#1a1a1a] text-[#f0f0e8] lg:-translate-y-4" : "bg-[#f0f0e8]"
              }`}
            >
              <div className="mb-2 flex items-start justify-between gap-4">
                <div
                  className={`text-xl font-bold tracking-widest uppercase ${
                    featured ? "text-[#7cb87c]" : "text-[#5c5c56]"
                  }`}
                >
                  {plan.name}
                </div>
                {plan.badge && (
                  <div className="bg-[#2d5a2d] px-2 py-1 text-xs font-black tracking-wider text-[#f0f0e8] uppercase">
                    {plan.badge}
                  </div>
                )}
              </div>
              <div className="mb-1 text-6xl font-black tracking-tighter">
                ${plan.priceUsd}
                <span
                  className={`ml-1 text-xl font-bold tracking-normal ${featured ? "text-[#d0d0c8]" : "text-[#3a3a36]"}`}
                >
                  /mo
                </span>
              </div>
              <div
                className={`mb-6 text-2xl font-black tracking-tight ${featured ? "text-[#7cb87c]" : "text-[#2d5a2d]"}`}
              >
                {plan.storage} storage
              </div>
              <p className="mb-8 flex-grow text-lg">{plan.tagline}</p>

              <Link
                to="/sign-up"
                className={`border-2 py-4 text-center font-black tracking-wider uppercase transition-colors ${
                  featured
                    ? "border-[#f0f0e8] bg-[#2d5a2d] text-[#f0f0e8] hover:bg-[#3a6a3a]"
                    : "border-[#1a1a1a] bg-[#1a1a1a] text-[#f0f0e8] hover:bg-[#2d5a2d]"
                }`}
              >
                Start free trial
              </Link>
            </div>
          );
        })}
      </div>

      <div className="mt-12 border-2 border-[#1a1a1a] bg-[#f0f0e8] p-6 md:mt-16 md:p-8">
        <div className="mb-4 text-sm font-black tracking-widest uppercase">Every plan includes</div>
        <ul className="grid grid-cols-1 gap-3 text-base font-bold sm:grid-cols-2">
          {INCLUDED.map((item) => (
            <li key={item} className="flex items-center gap-3">
              <span aria-hidden="true" className="text-xl text-[#2d5a2d]">
                ✓
              </span>
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
