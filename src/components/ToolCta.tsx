import { Link } from "@tanstack/react-router";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";
import { SAMPLE_REVIEW_PATH } from "@/lib/sampleReview";

type RelatedLink = {
  to:
    | "/tools/frameio-cost-calculator"
    | "/tools/video-revision-rounds"
    | "/templates/video-client-feedback-email";
  label: string;
  description: string;
};

const RELATED: readonly RelatedLink[] = [
  {
    to: "/tools/frameio-cost-calculator",
    label: "Frame.io cost calculator",
    description: "Work out what Frame.io costs per user for your team size and storage.",
  },
  {
    to: "/tools/video-revision-rounds",
    label: "Revision rounds clause generator",
    description: "Write the revisions clause, kickoff email and quote line for your next project.",
  },
  {
    to: "/templates/video-client-feedback-email",
    label: "Client feedback email templates",
    description: "Copy-paste emails for first cuts, late feedback and final sign-off.",
  },
];

/** Closing CTA plus related free tools, shared by the free tool and template pages. */
export function ToolCta({ current }: { current: RelatedLink["to"] }) {
  const related = RELATED.filter((link) => link.to !== current);

  return (
    <>
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-16 md:py-20">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-8 text-2xl leading-none font-black tracking-tighter uppercase md:text-3xl">
            More free tools.
          </h2>
          <ul className="grid gap-6 md:grid-cols-2">
            {related.map((link) => (
              <li
                key={link.to}
                className="border-2 border-[var(--border)] bg-[var(--background)] p-6"
              >
                <Link
                  to={link.to}
                  className="text-lg font-black tracking-tight underline underline-offset-4 hover:text-[var(--accent)]"
                >
                  {link.label}
                </Link>
                <p className="mt-2 text-sm text-[var(--foreground-muted)]">{link.description}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="bg-[var(--surface-strong)] px-6 py-16 text-[var(--foreground-inverse)] md:py-24">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <h2 className="mb-4 text-4xl leading-[0.9] font-black tracking-tighter uppercase md:text-6xl">
            Collect every note on the exact frame.
          </h2>
          <p className="mb-8 max-w-xl text-lg font-medium text-[var(--foreground-subtle)]">
            With cutroom, clients comment on the exact point of the video without an account. They
            just type their name. Share links can have a password and expire after 1, 7 or 30 days,
            and every note exports as CSV. {TRIAL_DAYS} days free, no card needed. Then from $
            {PLANS[0].priceUsd}/month for the whole team, with unlimited members, and a refund
            within 14 days of your first payment.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[var(--accent-light)] bg-[var(--accent-light)] px-8 py-5 text-base font-black tracking-wider text-[var(--surface-strong)] uppercase transition-colors hover:border-[var(--foreground-inverse)] hover:bg-[var(--foreground-inverse)] md:text-xl"
          >
            Start your {TRIAL_DAYS}-day free trial
          </Link>
          <a
            href={SAMPLE_REVIEW_PATH}
            className="mt-6 font-bold underline underline-offset-4 hover:text-[var(--accent-light)]"
          >
            Or try the demo review first
          </a>
        </div>
      </section>
    </>
  );
}
