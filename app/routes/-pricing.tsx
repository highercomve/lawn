import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";
import { PlanCards } from "@/components/PlanCards";
import { MICROSOFT_STORE } from "@/lib/desktop";
import { FRAMEIO_PRO, PLANS, STARTING_PRICE_USD, TRIAL_DAYS } from "@/lib/plans";

export default function PricingPage() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-6 pt-24 pb-16 md:pt-32 md:pb-24">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-7xl leading-[0.85] font-black tracking-tighter uppercase md:text-9xl">
            PRICING.
          </h1>
          <p className="mt-8 max-w-2xl text-2xl font-bold md:text-3xl">
            One price for the whole team. Not per member. Not per project.{" "}
            <span className="text-[#888]">From ${STARTING_PRICE_USD}/month.</span>
          </p>
        </div>
      </section>

      {/* Pricing Cards */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-6xl">
          <PlanCards />
          <div className="mt-8 flex flex-col gap-3 border-2 border-[#1a1a1a] bg-[#1a1a1a] p-6 text-[#f0f0e8] md:flex-row md:items-center md:justify-between md:gap-8 md:p-8">
            <p className="max-w-2xl text-base leading-relaxed md:text-lg">
              <strong className="font-black">Desktop app included on every plan.</strong> Upload and
              download whole folders, review cuts and get notified when a client comments, on
              Windows, macOS or Linux.
            </p>
            <div className="flex shrink-0 flex-col gap-2 text-sm font-bold">
              <Link to="/desktop" className="underline underline-offset-4 hover:text-[#7cb87c]">
                Download the desktop app →
              </Link>
              {MICROSOFT_STORE.live && (
                <a
                  href={MICROSOFT_STORE.url}
                  className="underline underline-offset-4 hover:text-[#7cb87c]"
                >
                  Get it from the Microsoft Store →
                </a>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-16 text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            FAQ.
          </h2>

          <div className="divide-y-2 divide-[#1a1a1a] border-y-2 border-[#1a1a1a]">
            {[
              {
                q: "What counts as a member?",
                a: "Anyone on your team: editors, producers, assistants, freelancers. Every plan has unlimited members at no extra charge.",
              },
              {
                q: "Can clients review without an account?",
                a: "Yes. Send a share link. They click, watch and comment on the exact frame. No sign-up.",
              },
              {
                q: "What happens if I hit the storage limit?",
                a: `Uploads pause until you free up space or move up a plan (${PLANS.map((plan) => `${plan.name} ${plan.storage}`).join(", ")}). Nothing is deleted.`,
              },
              {
                q: "Is there a free trial?",
                a: `Yes. Your first team gets ${TRIAL_DAYS} days of the Basic plan free, with no card required (one trial per person). When the ${TRIAL_DAYS} days end, you choose a plan to keep going.`,
              },
              {
                q: "What if it's not for me?",
                a: "Every plan has a 14-day money-back guarantee on your first payment. Request the refund from your team settings, no questions asked. It applies once per person.",
              },
              {
                q: "How does this compare to Frame.io?",
                a: `Frame.io Pro is $${FRAMEIO_PRO.pricePerMemberUsd} per member per month, up to ${FRAMEIO_PRO.maxMembers} members, so a team of 5 pays $${FRAMEIO_PRO.pricePerMemberUsd * 5} a month. Here the whole team is $${PLANS[1].priceUsd} on Pro, and you never pay per person.`,
              },
            ].map((item, i) => (
              <div key={i} className="py-8">
                <h3 className="mb-3 text-xl font-black tracking-tight uppercase md:text-2xl">
                  {item.q}
                </h3>
                <p className="text-lg font-medium text-[#888]">{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[#1a1a1a] px-6 py-32 text-[#f0f0e8]">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-4 text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            Still reading?
          </h2>
          <p className="mb-12 text-xl font-medium text-[#888]">
            Just try it. {TRIAL_DAYS} days free, no card required.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[#f0f0e8] bg-[#f0f0e8] px-12 py-6 text-2xl font-black tracking-wider text-[#1a1a1a] uppercase shadow-[8px_8px_0px_0px_rgba(45,90,45,1)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[#2d5a2d] hover:bg-[#2d5a2d] hover:text-[#f0f0e8] hover:shadow-[4px_4px_0px_0px_rgba(45,90,45,1)]"
          >
            START FREE TRIAL
          </Link>
        </div>
      </section>
    </MarketingLayout>
  );
}
