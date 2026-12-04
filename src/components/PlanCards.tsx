import { Link } from "@tanstack/react-router";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";

const INCLUDED = [
  "Unlimited members",
  "Unlimited projects",
  "Reviewers need no account",
  "Password and expiring share links",
];

export function PlanCards() {
  return (
    <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-3">
      {PLANS.map((plan) => {
        const featured = plan.id === "pro";
        return (
          <div
            key={plan.id}
            className={`flex flex-col border-2 border-[#1a1a1a] p-8 shadow-[8px_8px_0px_0px_var(--shadow-color)] ${
              featured ? "bg-[#1a1a1a] text-[#f0f0e8] lg:-translate-y-4" : "bg-[#f0f0e8]"
            }`}
          >
            <div className="mb-2 flex items-start justify-between gap-4">
              <div
                className={`text-xl font-bold tracking-widest uppercase ${
                  featured ? "text-[#7cb87c]" : "text-[#888]"
                }`}
              >
                {plan.name}
              </div>
              {plan.badge && (
                <div className="-rotate-3 bg-[#2d5a2d] px-2 py-1 text-xs font-black tracking-wider text-[#f0f0e8] uppercase">
                  {plan.badge}
                </div>
              )}
            </div>
            <div className="mb-1 text-6xl font-black tracking-tighter">
              ${plan.priceUsd}
              <span className="text-2xl text-[#888]">/mo</span>
            </div>
            <div className="mb-4 font-mono text-sm font-bold tracking-wider text-[#888] uppercase">
              Flat. Whole team.
            </div>
            <p className="mb-8 text-lg font-medium">{plan.tagline}</p>

            <ul className="mb-8 flex-grow space-y-3 text-lg font-bold">
              <li className="flex items-center gap-3">
                <span className={`text-2xl ${featured ? "text-[#7cb87c]" : "text-[#2d5a2d]"}`}>
                  ✓
                </span>
                {plan.storage} storage
              </li>
              {INCLUDED.map((item) => (
                <li key={item} className="flex items-center gap-3">
                  <span className={`text-2xl ${featured ? "text-[#7cb87c]" : "text-[#2d5a2d]"}`}>
                    ✓
                  </span>
                  {item}
                </li>
              ))}
            </ul>

            <Link
              to="/sign-up"
              className={`border-2 py-4 text-center font-black uppercase transition-colors ${
                featured
                  ? "border-[#f0f0e8] bg-[#f0f0e8] text-[#1a1a1a] hover:bg-[#d8d8d0]"
                  : "border-[#1a1a1a] bg-[#1a1a1a] text-[#f0f0e8] hover:bg-[#2d5a2d]"
              }`}
            >
              Try {plan.name} free for {TRIAL_DAYS} days
            </Link>
          </div>
        );
      })}
    </div>
  );
}
