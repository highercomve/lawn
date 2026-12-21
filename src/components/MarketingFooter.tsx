import { Link } from "@tanstack/react-router";
import { Logo } from "./Logo";

export function MarketingFooter() {
  return (
    <footer className="border-t-2 border-[#1a1a1a] bg-[#1a1a1a] py-16 text-[#f0f0e8]">
      <div className="mx-auto max-w-7xl px-4 md:px-10">
        <div className="mb-16 grid grid-cols-2 gap-12 md:grid-cols-3 lg:grid-cols-6">
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Product
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <Link
                  to="/pricing"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Pricing
                </Link>
              </li>
              <li>
                <Link
                  to="/desktop"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Desktop app
                </Link>
              </li>
              <li>
                <Link
                  to="/sign-up"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Start free trial
                </Link>
              </li>
              <li>
                <Link
                  to="/sign-in"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Sign in
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Compare
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <Link
                  to="/compare/frameio"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  cutroom vs Frame.io
                </Link>
              </li>
              <li>
                <Link
                  to="/compare/wipster"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  cutroom vs Wipster
                </Link>
              </li>
              <li>
                <Link
                  to="/compare/vimeo-review"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  cutroom vs Vimeo review
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Free tools
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <Link
                  to="/tools/frameio-cost-calculator"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Frame.io cost calculator
                </Link>
              </li>
              <li>
                <Link
                  to="/tools/video-revision-rounds"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Revision rounds clause
                </Link>
              </li>
              <li>
                <Link
                  to="/templates/video-client-feedback-email"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Client feedback emails
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Guides
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <Link
                  to="/guides/send-video-to-client-for-review"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Send a video to a client
                </Link>
              </li>
              <li>
                <Link
                  to="/guides/video-approval-workflow"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Video approval workflow
                </Link>
              </li>
              <li>
                <Link
                  to="/guides/frameio-alternative-davinci-resolve"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Frame.io alternative for Resolve
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Use cases
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <Link
                  to="/for/video-editors"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  For video editors
                </Link>
              </li>
              <li>
                <Link
                  to="/for/agencies"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  For agencies
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-black tracking-widest text-[#888] uppercase">
              Company
            </h3>
            <ul className="space-y-1 text-sm font-bold">
              <li>
                <a
                  href="https://devcrowd.it/"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  About DevCrowdIT
                </a>
              </li>
              <li>
                <a
                  href="https://devcrowd.it/#trust"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  How we handle your work
                </a>
              </li>
              <li>
                <Link
                  to="/privacy"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  Privacy policy
                </Link>
              </li>
              <li>
                <a
                  href="mailto:support@devcrowd.it"
                  className="inline-block py-2.5 transition-colors hover:text-[#7cb87c]"
                >
                  support@devcrowd.it
                </a>
              </li>
            </ul>
          </div>
        </div>
        <div className="flex flex-col items-start justify-between gap-4 border-t border-[#333] pt-8 md:flex-row md:items-center">
          <Logo size="lg" />
          <span className="text-sm text-[#b8b8b0]">
            Video review for creative teams. Built and run by{" "}
            <a
              href="https://devcrowd.it/"
              className="text-[#f0f0e8] underline hover:text-[#7cb87c]"
            >
              DevCrowdIT
            </a>
            .
          </span>
          <Link
            to="/es"
            lang="es"
            hrefLang="es"
            className="text-sm underline underline-offset-4 hover:text-[#7cb87c]"
          >
            Español
          </Link>
        </div>
      </div>
    </footer>
  );
}
