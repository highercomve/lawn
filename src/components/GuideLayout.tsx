import type { ReactNode } from "react";
import { Link, type LinkProps } from "@tanstack/react-router";
import { MarketingLayout } from "@/components/MarketingLayout";
import { GUIDE_UPDATED_LABEL, type GuideFaq } from "@/lib/guideSeo";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";
import { SAMPLE_REVIEW_PATH } from "@/lib/sampleReview";

export type GuideTocItem = { id: string; label: string };

export type GuideRelatedLink = {
  to: LinkProps["to"];
  title: string;
  description: string;
};

type GuideLayoutProps = {
  title: ReactNode;
  summary: string;
  /** Section anchors. Each id must match an `id` on an h2 in the body. */
  toc: ReadonlyArray<GuideTocItem>;
  /** When given, an "FAQ" section is rendered after the body and added to the table of contents. */
  faqs?: ReadonlyArray<GuideFaq>;
  related: ReadonlyArray<GuideRelatedLink>;
  children: ReactNode;
};

const FAQ_ID = "faq";
const STARTING_PRICE = PLANS[0].priceUsd;

// Guides are written as plain JSX (h2, h3, p, ul, ol, table, blockquote, a), so
// the typography lives here as descendant selectors instead of on every element.
const bodyClass = [
  "font-sans text-[17px] leading-[1.75] md:text-lg md:leading-[1.75]",
  "[overflow-wrap:anywhere]",
  "[&_h2]:mt-16 [&_h2]:mb-5 [&_h2]:scroll-mt-24 [&_h2]:border-t-2 [&_h2]:border-[var(--border)] [&_h2]:pt-8 [&_h2]:text-3xl [&_h2]:leading-[1.05] [&_h2]:font-black [&_h2]:tracking-tighter md:[&_h2]:text-4xl",
  "[&_h3]:mt-10 [&_h3]:mb-3 [&_h3]:text-xl [&_h3]:leading-tight [&_h3]:font-black [&_h3]:tracking-tight md:[&_h3]:text-2xl",
  "[&_p]:my-5",
  "[&_strong]:font-black",
  "[&_a]:font-bold [&_a]:text-[var(--accent)] [&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-[var(--accent-hover)]",
  "[&_ul]:my-5 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-5 [&_ol]:list-decimal [&_ol]:pl-6",
  "[&_li]:my-2 [&_li]:pl-1 [&_li]:marker:font-black",
  "[&_blockquote]:my-8 [&_blockquote]:border-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:bg-[var(--surface-alt)] [&_blockquote]:p-5 [&_blockquote]:text-base [&_blockquote]:leading-relaxed [&_blockquote_p]:my-3 [&_blockquote_p:first-child]:mt-0 [&_blockquote_p:last-child]:mb-0 md:[&_blockquote]:p-6",
  "[&_table]:my-8 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-2 [&_table]:border-[var(--border)] [&_table]:text-base [&_table]:leading-snug",
  "[&_th]:min-w-[7rem] [&_th]:bg-[var(--surface-strong)] [&_th]:p-3 [&_th]:text-left [&_th]:text-xs [&_th]:font-black [&_th]:tracking-wider [&_th]:text-[var(--foreground-inverse)] [&_th]:uppercase",
  "[&_td]:min-w-[7rem] [&_td]:[overflow-wrap:normal] [&_td]:border-t-2 [&_td]:border-[var(--border-subtle)] [&_td]:p-3 [&_td]:align-top",
  "[&_code]:bg-[var(--surface-muted)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em]",
].join(" ");

const ctaButtonClass =
  "block border-2 border-[var(--foreground-inverse)] px-6 py-4 text-center text-base font-black tracking-wide uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-light)]";

export function GuideLayout({ title, summary, toc, faqs, related, children }: GuideLayoutProps) {
  const tocItems = faqs?.length ? [...toc, { id: FAQ_ID, label: "FAQ" }] : toc;

  return (
    <MarketingLayout>
      {/* Header */}
      <header className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-16 pb-12 md:pt-24 md:pb-16">
        <div className="mx-auto max-w-4xl">
          <p className="mb-6 text-sm font-black tracking-widest text-[var(--foreground-muted)] uppercase">
            Guide
          </p>
          <h1 className="text-4xl leading-[0.95] font-black tracking-tighter [overflow-wrap:anywhere] uppercase sm:text-6xl md:text-7xl">
            {title}
          </h1>
          <p className="mt-8 max-w-[60ch] font-sans text-xl leading-snug font-bold md:text-2xl">
            {summary}
          </p>
          <p className="mt-6 text-sm text-[var(--foreground-muted)]">
            Updated {GUIDE_UPDATED_LABEL}
          </p>
        </div>
      </header>

      {/* Table of contents and body */}
      <section className="bg-[var(--background)] px-6 py-12 md:py-16">
        <div className="mx-auto max-w-4xl">
          <nav aria-label="On this page" className="mb-12 border-2 border-[var(--border)] p-6">
            <h2 className="mb-4 text-sm font-black tracking-widest uppercase">On this page</h2>
            <ol className="list-decimal space-y-1 pl-6 font-sans text-base font-bold marker:font-black">
              {tocItems.map((item) => (
                <li key={item.id} className="py-1 pl-1">
                  <a
                    href={`#${item.id}`}
                    className="underline underline-offset-4 hover:text-[var(--accent)]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <article className={`max-w-[70ch] ${bodyClass}`}>
            {children}

            {faqs?.length ? (
              <>
                <h2 id={FAQ_ID}>FAQ</h2>
                {faqs.map((faq) => (
                  <div key={faq.q}>
                    <h3>{faq.q}</h3>
                    <p>{faq.a}</p>
                  </div>
                ))}
              </>
            ) : null}
          </article>
        </div>
      </section>

      {/* Call to action */}
      <section className="border-y-2 border-[var(--border)] bg-[var(--surface-strong)] px-6 py-16 text-[var(--foreground-inverse)] md:py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
            Try it on a real cut.
          </h2>
          <p className="mt-6 max-w-[60ch] font-sans text-lg leading-relaxed text-[var(--foreground-subtle)]">
            Open the sample review the way a client would, with no account. Or start a trial with
            your own footage, no card required. cutroom is a flat price per team from $
            {STARTING_PRICE} a month, with unlimited members.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <a
              href={SAMPLE_REVIEW_PATH}
              className={`${ctaButtonClass} bg-transparent hover:bg-[var(--foreground-inverse)] hover:text-[var(--surface-strong)]`}
            >
              Try a real review without signing up
            </a>
            <Link
              to="/sign-up"
              className={`${ctaButtonClass} bg-[var(--accent)] hover:bg-[var(--accent-hover)]`}
            >
              Start your {TRIAL_DAYS}-day free trial
            </Link>
          </div>
          <p className="mt-4 text-sm text-[var(--foreground-subtle)]">
            Full refund within 14 days of your first payment. Prefer a native app? Get the{" "}
            <Link to="/desktop" className="underline underline-offset-4">
              desktop app for Windows, macOS and Linux
            </Link>
            .
          </p>
        </div>
      </section>

      {/* Related */}
      {related.length ? (
        <section className="bg-[var(--background)] px-6 py-16 md:py-20">
          <div className="mx-auto max-w-4xl">
            <h2 className="mb-8 text-sm font-black tracking-widest uppercase">Related</h2>
            <ul className="grid gap-4 sm:grid-cols-2">
              {related.map((link) => (
                <li key={link.title}>
                  <Link
                    to={link.to}
                    className="block h-full border-2 border-[var(--border)] p-5 transition-colors hover:bg-[var(--surface-strong)] hover:text-[var(--foreground-inverse)]"
                  >
                    <span className="block text-lg font-black tracking-tight underline underline-offset-4">
                      {link.title}
                    </span>
                    <span className="mt-2 block font-sans text-sm leading-snug">
                      {link.description}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </MarketingLayout>
  );
}
