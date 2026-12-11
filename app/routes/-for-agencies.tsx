import { TRIAL_DAYS } from "@/lib/plans";
import { Link } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";

const painPoints = [
  {
    id: "01",
    title: "ADDING A FREELANCER SHOULDN'T COST $15/MO",
    description:
      'You hired them for a two-week project. Why are you paying a monthly seat fee? cutroom is one flat price for the whole team. Unlimited members. Add your whole roster — full-timers, freelancers, that one intern who\'s "really good at Premiere."',
  },
  {
    id: "02",
    title: "CLIENTS NEED NO-ACCOUNT REVIEW",
    description:
      "Your client doesn't want to create an account. They want to watch the video, leave a comment at 0:47 that says \"make it pop more,\" and move on with their day. Send a link. That's it.",
  },
  {
    id: "03",
    title: "MANAGING 12 CLIENTS SHOULDN'T REQUIRE A PM TOOL",
    description:
      "Unlimited projects, organized by team. No per-project limits, no storage gotchas. Every client gets their own space. You get your sanity back.",
  },
  {
    id: "04",
    title: "THE FOOTAGE AND THE CUT IN ONE PLACE",
    description:
      "Every project gets a drive for raw footage, logos and music, right next to the cut your client is reviewing. No hunting through three Dropbox links at 2:47pm.",
  },
];

const comparisons = [
  {
    size: "3-PERSON TEAM",
    competitor: "$45",
    cutroom: "$25",
    saved: "$240",
    commentary: "That's a lot of coffee.",
  },
  {
    size: "5-PERSON TEAM",
    competitor: "$75",
    cutroom: "$25",
    saved: "$600",
    commentary: "A nice camera lens, actually.",
  },
  {
    size: "6 + FREELANCERS",
    competitor: "Pro stops at 5",
    cutroom: "$25",
    saved: "Every seat",
    commentary: "Frame.io Pro caps at 5 members. We never cap.",
  },
];

export default function ForAgencies() {
  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-7xl">
          <div className="mb-6">
            <span className="text-sm font-bold tracking-widest text-[#888] uppercase">
              /FOR AGENCIES
            </span>
          </div>
          <h1 className="text-5xl leading-[0.85] font-black tracking-tighter uppercase sm:text-7xl md:text-8xl lg:text-9xl">
            STOP PAYING
            <br />
            PER SEAT.
            <br />
            <span className="text-[#2d5a2d]">START SHIPPING</span>
            <br />
            WORK.
          </h1>
          <div className="mt-12 max-w-2xl">
            <p className="text-xl font-medium text-[#1a1a1a] md:text-2xl">
              You're a 15-person agency with 30 freelancers rotating through. Per-seat pricing
              wasn't built for you. It was built to charge you more.
            </p>
            <p className="mt-4 text-lg font-medium text-[#888]">
              cutroom is video review for creative teams. Unlimited members, from $9/month. The
              whole agency, not per editor.
            </p>
          </div>
          <div className="mt-12 flex flex-col gap-4 sm:flex-row">
            <Link
              to="/sign-up"
              className="border-2 border-[#1a1a1a] bg-[#1a1a1a] px-8 py-5 text-center text-lg font-black tracking-wider text-[#f0f0e8] uppercase shadow-[8px_8px_0px_0px_var(--shadow-color)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:bg-[#2d5a2d] hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
            >
              START YOUR TEAM
            </Link>
            <div className="border-2 border-[#1a1a1a] bg-[#f0f0e8] px-8 py-5 shadow-[8px_8px_0px_0px_var(--shadow-color)]">
              <span className="block text-3xl leading-none font-black">From $9/mo</span>
              <span className="mt-1 block text-xs font-bold tracking-wider text-[#888] uppercase">
                Unlimited members. Seriously.
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Pain Points */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-7xl">
          <h2 className="mb-6 text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
            AGENCY LIFE
            <br />
            IS HARD ENOUGH.
          </h2>
          <p className="mb-16 max-w-2xl text-xl font-medium text-[#888]">
            Your video review tool shouldn't make it harder. Here are the problems we actually
            solve.
          </p>

          <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
            {painPoints.map((point) => (
              <div
                key={point.id}
                className="flex flex-col border-2 border-[#1a1a1a] bg-[#f0f0e8] shadow-[8px_8px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-1 hover:-translate-y-1 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
              >
                <div className="flex items-center gap-4 border-b-2 border-[#1a1a1a] bg-[#1a1a1a] px-6 py-4 text-[#f0f0e8]">
                  <span className="text-sm font-black text-[#7cb87c]">/{point.id}</span>
                </div>
                <div className="flex-grow p-6 md:p-8">
                  <h3 className="mb-4 text-xl leading-tight font-black tracking-tight uppercase md:text-2xl">
                    {point.title}
                  </h3>
                  <p className="text-base leading-relaxed font-medium text-[#1a1a1a]">
                    {point.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-12 text-base font-medium text-[#1a1a1a]">
            The desktop app for Windows, macOS and Linux is included on every plan. It moves whole
            folders with resumable transfers, has a file manager with previews for each project, and
            notifies you when a client comments.{" "}
            <Link to="/desktop" className="font-bold underline underline-offset-4">
              Get the desktop app →
            </Link>
          </p>
        </div>
      </section>

      {/* Cost Comparison */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] px-6 py-24 md:py-32">
        <div className="mx-auto max-w-7xl">
          <div className="flex flex-col gap-16 lg:flex-row">
            <div className="lg:w-1/3">
              <h2 className="mb-6 text-5xl leading-none font-black tracking-tighter uppercase md:text-7xl">
                DO THE
                <br />
                MATH.
              </h2>
              <p className="max-w-sm text-xl font-medium text-[#888]">
                Frame.io Pro is $15 per member per month, up to 5 members. cutroom Pro is $25 a
                month for the whole team. Here's what that looks like at agency scale.
              </p>
            </div>

            <div className="flex flex-col gap-6 lg:w-2/3">
              {comparisons.map((row) => (
                <div
                  key={row.size}
                  className="border-2 border-[#1a1a1a] shadow-[8px_8px_0px_0px_var(--shadow-color)] transition-all hover:translate-x-1 hover:-translate-y-1 hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
                >
                  <div className="flex flex-col md:flex-row">
                    {/* Team size label */}
                    <div className="flex flex-col justify-center border-b-2 border-[#1a1a1a] bg-[#1a1a1a] p-6 text-[#f0f0e8] md:w-1/3 md:border-r-2 md:border-b-0 md:p-8">
                      <span className="mb-1 text-xs font-bold tracking-widest text-[#7cb87c]">
                        TEAM SIZE
                      </span>
                      <span className="text-2xl leading-none font-black tracking-tight uppercase md:text-3xl">
                        {row.size}
                      </span>
                    </div>

                    {/* Comparison numbers */}
                    <div className="flex flex-grow flex-col sm:flex-row">
                      <div className="flex-1 border-b-2 border-[#1a1a1a] bg-[#ffffff] p-6 sm:border-r-2 sm:border-b-0 md:p-8">
                        <span className="mb-1 block text-xs font-bold tracking-widest text-[#888]">
                          FRAME.IO
                        </span>
                        <span className="text-3xl font-black text-[#dc2626]">{row.competitor}</span>
                        {row.competitor.startsWith("$") && (
                          <span className="text-sm font-bold text-[#888]">/mo</span>
                        )}
                      </div>
                      <div className="flex-1 border-b-2 border-[#1a1a1a] bg-[#f0f0e8] p-6 sm:border-r-2 sm:border-b-0 md:p-8">
                        <span className="mb-1 block text-xs font-bold tracking-widest text-[#888]">
                          CUTROOM
                        </span>
                        <span className="text-3xl font-black text-[#2d5a2d]">{row.cutroom}</span>
                        <span className="text-sm font-bold text-[#888]">/mo</span>
                      </div>
                      <div className="flex-1 bg-[#f0f0e8] p-6 md:p-8">
                        <span className="mb-1 block text-xs font-bold tracking-widest text-[#888]">
                          YOU SAVE / YEAR
                        </span>
                        <span className="text-3xl font-black text-[#2d5a2d]">{row.saved}</span>
                        <p className="mt-2 text-sm font-bold text-[#888]">{row.commentary}</p>
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              <div className="border-2 border-[#1a1a1a] bg-[#1a1a1a] p-6 text-[#f0f0e8] md:p-8">
                <p className="text-lg font-bold">
                  <span className="text-[#7cb87c]">The pattern:</span> They charge more as you grow.
                  We don't. Your 50th member costs the same as your first — $0 extra.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#2d5a2d] px-6 py-32 text-[#f0f0e8]">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-8 text-6xl leading-[0.85] font-black tracking-tighter uppercase md:text-8xl lg:text-9xl">
            START YOUR
            <br />
            TEAM.
          </h2>
          <p className="mb-4 max-w-lg text-xl font-medium md:text-2xl">
            From $9/month. Unlimited members. Unlimited projects. No per-user pricing. Ever.
          </p>
          <p className="mb-12 text-lg font-medium text-[#f0f0e8]/60">
            {TRIAL_DAYS}-day free trial, no card required. Your first freelancer will thank you.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[#f0f0e8] bg-[#f0f0e8] px-12 py-6 text-2xl font-black tracking-wider text-[#1a1a1a] uppercase shadow-[8px_8px_0px_0px_rgba(0,0,0,0.3)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[#f0f0e8] hover:bg-[#1a1a1a] hover:text-[#f0f0e8] hover:shadow-[4px_4px_0px_0px_rgba(0,0,0,0.3)]"
          >
            START YOUR TEAM
          </Link>
        </div>
      </section>
    </MarketingLayout>
  );
}
