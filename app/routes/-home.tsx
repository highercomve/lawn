import { Link } from "@tanstack/react-router";
import { MarketingFooter } from "@/components/MarketingFooter";
import { PlanCards } from "@/components/PlanCards";
import { FRAMEIO_PRO, PLANS, STARTING_PRICE_USD, TRIAL_DAYS } from "@/lib/plans";
import { SAMPLE_REVIEW_PATH } from "@/lib/sampleReview";
import { MICROSOFT_STORE } from "@/lib/desktop";
import { MarketingNav } from "@/components/MarketingNav";

const BASIC_PLAN = PLANS[0];
const PRO_PLAN = PLANS[1];
const STUDIO_PLAN = PLANS[PLANS.length - 1];
const TEAM_SIZE = 5;
const FRAMEIO_TEAM_MONTHLY = FRAMEIO_PRO.pricePerMemberUsd * TEAM_SIZE;
const YEARLY_SAVINGS = (FRAMEIO_TEAM_MONTHLY - BASIC_PLAN.priceUsd) * 12;

const TRIAL_CTA = `Start ${TRIAL_DAYS}-day free trial`;
const REASSURANCE = `${TRIAL_DAYS}\u2011day free trial · No card required · 14\u2011day money\u2011back guarantee on your first payment`;

const primaryButton =
  "inline-flex items-center justify-center gap-2 border-2 border-[#1a1a1a] bg-[#2d5a2d] font-black tracking-wider text-[#f0f0e8] uppercase transition-colors hover:bg-[#3a6a3a] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1a1a1a]";

function HomeNav() {
  return <MarketingNav pricingHref="#pricing" />;
}

const PREVIEW_COMMENTS = [
  { pin: 1, time: "00:24", who: "Ana · client", text: "Can this shot be a little warmer?" },
  { pin: 2, time: "01:12", who: "Ana · client", text: "Make the logo 10% bigger here." },
];
const ACTIVE_PIN = 2;

// A drawn preview of the review screen: one shot, the client's note pinned to
// the thing it's about, and the same note on the scrubber and in the list.
function ReviewPreview() {
  return (
    <figure
      aria-label="Example: a client's note pinned to the logo in a frame, at timecode 01:12"
      className="border-2 border-[#1a1a1a] bg-white shadow-[8px_8px_0px_0px_var(--shadow-color)] md:shadow-[12px_12px_0px_0px_var(--shadow-color)]"
    >
      <div className="hidden items-center justify-between border-b-2 border-[#1a1a1a] px-3.5 py-2.5 text-xs font-bold md:flex">
        <span>norte-brand-film_v3.mp4</span>
        <span className="font-semibold text-[#5c5c56]">2 comments</span>
      </div>
      <div
        aria-hidden="true"
        className="relative aspect-[16/7] overflow-hidden md:aspect-video"
        style={{
          background: "linear-gradient(180deg, #e9b77a 0%, #d98f5c 48%, #7a4a34 49%, #3b2a22 100%)",
        }}
      >
        <div className="absolute top-[16%] left-[14%] aspect-square w-[9%] rounded-full bg-[#f6dca8] opacity-90" />
        <div className="absolute right-[12%] bottom-[22%] flex h-[38%] w-[38%] items-center justify-center border-[3px] border-[#1a1a1a] bg-[#f0f0e8]">
          <span className="text-[clamp(14px,3.2vw,30px)] font-black tracking-tighter text-[#1a1a1a]">
            NORTE.
          </span>
        </div>
        <div className="absolute right-[10%] bottom-[19%] h-[44%] w-[42%] border-2 border-dashed border-[#7cb87c]" />
        <span className="absolute right-[6%] bottom-[56%] flex size-7 items-center justify-center rounded-full border-2 border-[#1a1a1a] bg-[#7cb87c] text-xs font-black md:size-[30px] md:text-[13px]">
          {ACTIVE_PIN}
        </span>
      </div>
      <div className="flex items-center gap-3 bg-[#1a1a1a] px-3.5 py-2.5 text-xs text-[#f0f0e8]">
        <span>01:12</span>
        <div className="relative h-1.5 flex-1 bg-[#4a4a46]">
          <div className="absolute inset-y-0 left-0 w-[46%] bg-[#7cb87c]" />
          <i className="absolute -top-[7px] left-[15%] hidden size-5 -translate-x-1/2 items-center justify-center rounded-full border-2 border-[#f0f0e8] bg-[#1a1a1a] text-[10px] font-black text-[#f0f0e8] not-italic md:flex">
            1
          </i>
          <i className="absolute -top-[7px] left-[46%] flex size-5 -translate-x-1/2 items-center justify-center rounded-full border-2 border-[#1a1a1a] bg-[#7cb87c] text-[10px] font-black text-[#1a1a1a] not-italic">
            {ACTIVE_PIN}
          </i>
        </div>
        <span>02:36</span>
      </div>
      <div className="px-3.5 pt-1 pb-3 md:pt-1.5 md:pb-3.5">
        {PREVIEW_COMMENTS.map((comment) => {
          const active = comment.pin === ACTIVE_PIN;
          return (
            <div
              key={comment.pin}
              className={`grid-cols-[auto_1fr] gap-3 border-b border-[#d8d8d0] py-3 text-[13px] leading-snug last:border-b-0 ${active ? "grid" : "hidden md:grid"}`}
            >
              <code
                className={`flex h-fit items-center gap-1.5 px-1.5 py-0.5 text-xs font-extrabold ${active ? "bg-[#7cb87c] text-[#1a1a1a]" : "bg-[#1a1a1a] text-[#f0f0e8]"}`}
              >
                <span aria-hidden="true">{comment.pin}</span>
                {comment.time}
              </code>
              <div>
                <div className="mb-0.5 text-[11px] font-extrabold tracking-widest text-[#2d5a2d] uppercase">
                  {comment.who}
                </div>
                {comment.text}
              </div>
            </div>
          );
        })}
      </div>
    </figure>
  );
}

const DRIVE_ROWS = [
  { depth: 0, name: "Spring spot", kind: "folder", meta: "" },
  { depth: 1, name: "Footage", kind: "folder", meta: "48 files" },
  { depth: 2, name: "A-cam", kind: "folder", meta: "31 files" },
  { depth: 2, name: "B-cam", kind: "folder", meta: "17 files" },
  { depth: 1, name: "Logos", kind: "folder", meta: "6 files" },
  { depth: 1, name: "Music", kind: "folder", meta: "2 files" },
  { depth: 1, name: "client-brief.pdf", kind: "file", meta: "2.1 MB" },
] as const;

// A drawn preview of a project's Assets drive, in the same style as the hero.
function DrivePreview() {
  return (
    <figure
      aria-label="Example: a project's Assets drive with folders for footage, logos and music"
      className="border-2 border-[#1a1a1a] bg-white shadow-[8px_8px_0px_0px_var(--shadow-color)] md:shadow-[12px_12px_0px_0px_var(--shadow-color)]"
    >
      <div className="flex items-center justify-between border-b-2 border-[#1a1a1a] px-3.5 py-2.5 text-xs font-bold">
        <span>Assets / Spring spot</span>
        <span className="font-semibold text-[#5c5c56]">57 files</span>
      </div>
      <ul className="py-1.5 text-[13px]">
        {DRIVE_ROWS.map((row) => (
          <li
            key={row.name}
            className="flex items-center justify-between gap-3 px-3.5 py-2"
            style={{ paddingLeft: `${14 + row.depth * 22}px` }}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className={
                  row.kind === "folder"
                    ? "h-3 w-4 shrink-0 border-2 border-[#1a1a1a] bg-[#7cb87c]"
                    : "h-4 w-3 shrink-0 border-2 border-[#1a1a1a] bg-[#f0f0e8]"
                }
              />
              <span className="truncate font-bold">{row.name}</span>
            </span>
            <span className="shrink-0 text-xs text-[#5c5c56]">{row.meta}</span>
          </li>
        ))}
      </ul>
      <div className="border-t-2 border-dashed border-[#7cb87c] bg-[#f0f0e8] px-3.5 py-3 text-xs font-bold text-[#2d5a2d]">
        Drop a folder here. Its structure stays.
      </div>
    </figure>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-12 text-4xl leading-none font-black tracking-tighter uppercase md:mb-16 md:text-6xl">
      {children}
    </h2>
  );
}

export default function Homepage() {
  // Force light mode variables for the homepage to override the global app.css dark mode behavior
  const lightModeVars = {
    "--background": "#f0f0e8",
    "--background-alt": "#1a1a1a",
    "--surface": "#ffffff",
    "--surface-alt": "#e8e8e0",
    "--surface-strong": "#1a1a1a",
    "--surface-muted": "#d8d8d0",
    "--foreground": "#1a1a1a",
    "--foreground-muted": "#888888",
    "--foreground-subtle": "#aaaaaa",
    "--foreground-inverse": "#f0f0e8",
    "--border": "#1a1a1a",
    "--border-subtle": "#cccccc",
    "--accent": "#2d5a2d",
    "--accent-hover": "#3a6a3a",
    "--accent-light": "#7cb87c",
    "--shadow-color": "#1a1a1a",
    "--shadow-accent": "rgba(45,90,45,1)",
  } as React.CSSProperties;

  return (
    <div
      className="min-h-screen font-mono selection:bg-[#2d5a2d] selection:text-[#f0f0e8]"
      style={{ ...lightModeVars, backgroundColor: "var(--background)", color: "var(--foreground)" }}
    >
      <HomeNav />

      {/* Hero: one message, one action, and what the client actually sees */}
      <section className="border-b-2 border-[#1a1a1a]">
        <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-6 px-4 pt-6 pb-12 md:gap-10 md:px-10 md:pt-20 md:pb-24 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div>
            <p className="text-xs font-extrabold tracking-[0.14em] text-[#2d5a2d] uppercase md:text-[13px]">
              Video review for creative teams
            </p>
            <h1 className="mt-4 text-[40px] leading-[0.98] font-black tracking-[-0.05em] md:mt-5 md:text-[64px]">
              Clients comment on the{" "}
              <span className="bg-[linear-gradient(transparent_72%,#7cb87c_72%)]">exact frame</span>
              .
            </h1>
            <p className="mt-5 max-w-[34em] text-base leading-relaxed md:mt-6 md:text-lg">
              Upload a cut and send one link. Your client presses play and leaves notes. No account
              needed
              <span className="hidden md:inline">, no app, no guessing which shot they meant</span>.
            </p>
            <div className="mt-7 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6 md:mt-9">
              <Link
                to="/sign-up"
                className={`${primaryButton} w-full px-6 py-4 text-[15px] whitespace-nowrap shadow-[6px_6px_0px_0px_var(--shadow-color)] sm:w-auto md:text-base`}
              >
                {TRIAL_CTA} →
              </Link>
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-bold whitespace-nowrap sm:gap-x-5">
                <a
                  href={SAMPLE_REVIEW_PATH}
                  className="py-1 text-[#2d5a2d] underline underline-offset-4"
                >
                  <span className="sm:hidden">Sample review →</span>
                  <span className="hidden sm:inline">Try a sample review →</span>
                </a>
                <a href="#tour" className="py-1 underline underline-offset-4">
                  <span className="sm:hidden">Tour</span>
                  <span className="hidden sm:inline">Watch the 37s tour</span>
                </a>
                <a href="#pricing" className="py-1 underline underline-offset-4">
                  <span className="sm:hidden">Pricing</span>
                  <span className="hidden sm:inline">See pricing</span>
                </a>
                <a href="#compare" className="py-1 underline underline-offset-4">
                  <span className="sm:hidden">vs Frame.io</span>
                  <span className="hidden sm:inline">Compare with Frame.io</span>
                </a>
              </div>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-[#3a3a36] md:mt-5">
              <strong className="text-[#1a1a1a]">From ${STARTING_PRICE_USD}/mo</strong> for the
              whole team · Unlimited members · 14&#8209;day money&#8209;back · Built by{" "}
              <a
                href="https://devcrowd.it/"
                className="text-[#1a1a1a] underline underline-offset-2"
              >
                DevCrowdIT
              </a>
            </p>
          </div>
          <ReviewPreview />
        </div>
      </section>

      {/* Value props */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8]">
        <div className="mx-auto grid max-w-7xl grid-cols-2 divide-[#1a1a1a] xl:grid-cols-4">
          {[
            {
              title: "No client accounts",
              desc: "Reviewers open the link and comment. Nothing to install or sign up for.",
            },
            {
              title: "Flat team price",
              desc: "One price covers everyone. Stop counting seats.",
            },
            {
              title: "Frame-accurate notes",
              desc: "Every comment carries its timecode. Resolve it when it's fixed.",
            },
            {
              title: "Private links",
              desc: "Add a password or an expiry date to any share link.",
            },
          ].map((item, i) => (
            <div
              key={item.title}
              className={`border-[#1a1a1a] p-5 md:p-10 ${i % 2 === 0 ? "border-r-2" : ""} ${i < 2 ? "border-b-2 xl:border-b-0" : ""} ${i === 1 ? "xl:border-r-2" : ""}`}
            >
              <h3 className="text-lg leading-tight font-black tracking-tight uppercase md:text-2xl">
                {item.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[#3a3a36] md:mt-3 md:text-base">
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Who runs it */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] text-[#f0f0e8]">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-8 md:flex-row md:items-center md:justify-between md:px-10 md:py-10">
          <p className="max-w-3xl text-base leading-relaxed md:text-lg">
            <strong className="font-black">Built and run by DevCrowdIT.</strong> Questions go to a
            real person at{" "}
            <a
              href="mailto:support@devcrowd.it"
              className="underline underline-offset-4 hover:text-[#7cb87c]"
            >
              support@devcrowd.it
            </a>
            .
          </p>
          <a
            href="https://devcrowd.it/"
            className="shrink-0 text-sm font-bold tracking-widest text-[#7cb87c] uppercase underline underline-offset-4"
          >
            About DevCrowdIT →
          </a>
        </div>
      </section>

      {/* How it works */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] py-16 md:py-28">
        <div className="mx-auto max-w-7xl px-4 md:px-10">
          <SectionTitle>How it works.</SectionTitle>
          <ol className="grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-10">
            {[
              {
                action: "Upload",
                desc: "Drag in your cut. We encode it for smooth playback in any browser.",
              },
              {
                action: "Share",
                desc: "Send one link. Your client doesn't need an account.",
              },
              {
                action: "Review",
                desc: "Notes land on exact frames. Resolve them, or export them as CSV.",
              },
            ].map((item, i) => (
              <li
                key={item.action}
                className="flex gap-5 border-2 border-[#1a1a1a] bg-[#f0f0e8] p-5 shadow-[8px_8px_0px_0px_var(--shadow-color)] md:flex-col md:gap-6 md:p-8"
              >
                <span className="flex size-12 shrink-0 items-center justify-center bg-[#1a1a1a] text-2xl font-black text-[#f0f0e8] md:size-14 md:text-3xl">
                  {i + 1}
                </span>
                <div>
                  <h3 className="text-2xl font-black tracking-tighter text-[#2d5a2d] uppercase md:text-3xl">
                    {item.action}
                  </h3>
                  <p className="mt-2 text-base leading-relaxed text-[#1a1a1a] md:text-lg">
                    {item.desc}
                  </p>
                </div>
              </li>
            ))}
          </ol>
          <figure id="tour" className="mx-auto mt-12 max-w-5xl scroll-mt-24 md:mt-20">
            <video
              className="block aspect-video w-full border-2 border-[#1a1a1a] bg-[#1a1a1a] shadow-[8px_8px_0px_0px_var(--shadow-color)]"
              src="/tour/cutroom-tour.mp4"
              poster="/tour/cutroom-tour-poster.jpg"
              controls
              playsInline
              preload="none"
              width={1920}
              height={1080}
            >
              <a href="/tour/cutroom-tour.mp4">Watch the Cutroom tour (MP4)</a>
            </video>
            <figcaption className="mt-5 text-sm leading-relaxed text-[#3a3a36] md:text-base">
              <strong className="text-[#1a1a1a]">The whole flow in 37 seconds:</strong> an editor
              uploads a cut and sends the link, the client leaves a note with just their name, and
              the editor sees it on the exact frame. No sound needed.
            </figcaption>
          </figure>
        </div>
      </section>

      {/* Project assets drive */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#f0f0e8] py-16 md:py-28">
        <div className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-10 px-4 md:px-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div>
            <p className="text-xs font-extrabold tracking-[0.14em] text-[#2d5a2d] uppercase md:text-[13px]">
              Project assets
            </p>
            <h2 className="mt-4 text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
              The footage lives next to the cut.
            </h2>
            <p className="mt-6 max-w-[34em] text-base leading-relaxed md:text-lg">
              Every project has its own drive for raw footage, logos, music and anything else the
              edit needs. Your team finds it all in the same place the review happens.
            </p>
            <ul className="mt-6 space-y-2.5 text-base font-bold">
              {[
                "Drop in whole folders. The structure stays.",
                "Create, rename and move folders like a drive.",
                "Download files, or whole folders in Chrome and Edge.",
                "Uses your plan's storage. No extra fees.",
              ].map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <span aria-hidden="true" className="text-[#2d5a2d]">
                    ✓
                  </span>
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <DrivePreview />
        </div>
      </section>

      {/* Desktop app */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] py-16 text-[#f0f0e8] md:py-28">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-4 md:px-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div>
            <p className="text-xs font-extrabold tracking-[0.14em] text-[#7cb87c] uppercase md:text-[13px]">
              Desktop app
            </p>
            <h2 className="mt-4 text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
              A native app for your desk.
            </h2>
            <p className="mt-6 max-w-[34em] text-base leading-relaxed text-[#d0d0c8] md:text-lg">
              Few review tools ship a native app. Cutroom has one for Windows, macOS and Linux,
              included on every plan. Your clients still review in the browser.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6">
              <Link
                to="/desktop"
                className="inline-flex items-center justify-center border-2 border-[#f0f0e8] bg-[#f0f0e8] px-6 py-4 text-[15px] font-black tracking-wider text-[#1a1a1a] uppercase transition-colors hover:border-[#2d5a2d] hover:bg-[#2d5a2d] hover:text-[#f0f0e8]"
              >
                Download the app →
              </Link>
              {MICROSOFT_STORE.live && (
                <a
                  href={MICROSOFT_STORE.url}
                  className="py-1 text-sm font-bold underline underline-offset-4 hover:text-[#7cb87c]"
                >
                  Get it from the Microsoft Store →
                </a>
              )}
            </div>
          </div>
          <ul className="grid grid-cols-1 gap-px self-center border-2 border-[#f0f0e8] bg-[#f0f0e8] sm:grid-cols-2">
            {[
              {
                title: "Whole folders",
                desc: "Upload and download whole folders and large files: footage, exports, project files. Transfers resume where they stopped.",
              },
              {
                title: "Review in the app",
                desc: "Watch cuts and leave timecoded comments without opening a browser.",
              },
              {
                title: "Project files",
                desc: "A file manager for each project, with previews.",
              },
              {
                title: "Client comments",
                desc: "The app notifies you when a client comments.",
              },
            ].map((item) => (
              <li key={item.title} className="bg-[#1a1a1a] p-5 md:p-6">
                <h3 className="text-lg font-black tracking-tight uppercase">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#d0d0c8] md:text-base">
                  {item.desc}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Comparison: matched rows, team-of-five cost first */}
      <section
        id="compare"
        className="scroll-mt-16 border-b-2 border-[#1a1a1a] bg-[#f0f0e8] py-16 md:py-28"
      >
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-4 md:px-10 lg:grid-cols-[1fr_2fr] lg:gap-16">
          <div>
            <h2 className="text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
              Pay for the team, not the seat.
            </h2>
            <p className="mt-6 max-w-sm text-lg leading-relaxed text-[#3a3a36]">
              Frame.io charges per member. Cutroom charges once for the whole team, however many
              people you invite.
            </p>
            <Link
              to="/compare/frameio"
              className="mt-6 inline-block text-sm font-bold underline underline-offset-4"
            >
              Full comparison →
            </Link>
            <Link
              to="/tools/frameio-cost-calculator"
              className="mt-3 block text-sm font-bold underline underline-offset-4"
            >
              Frame.io cost for your team →
            </Link>
          </div>

          <div className="border-2 border-[#1a1a1a] bg-white shadow-[8px_8px_0px_0px_var(--shadow-color)] md:shadow-[12px_12px_0px_0px_var(--shadow-color)]">
            <div className="flex flex-col gap-1 border-b-2 border-[#1a1a1a] bg-[#1a1a1a] p-5 text-[#f0f0e8] md:flex-row md:flex-wrap md:items-baseline md:justify-between md:p-8">
              <span className="text-xs font-bold tracking-widest text-[#bcd8bc] uppercase md:text-sm">
                A team of {TEAM_SIZE}, per month
              </span>
              <span className="text-2xl font-black tracking-tight md:text-3xl">
                <span className="text-[#7cb87c]">${BASIC_PLAN.priceUsd}</span>
                <span className="mx-2 text-base font-bold text-[#d0d0c8]">vs</span>
                <span>${FRAMEIO_TEAM_MONTHLY}</span>
              </span>
              <span className="text-sm font-bold text-[#7cb87c] md:basis-full md:text-right">
                Saves ${YEARLY_SAVINGS} a year
              </span>
            </div>
            <table className="w-full text-left text-sm md:text-base">
              <thead>
                <tr className="border-b-2 border-[#1a1a1a]">
                  <th className="w-[26%] p-4 md:w-1/3 md:p-5" />
                  <th className="p-4 text-xs font-black tracking-widest text-[#2d5a2d] uppercase md:p-5 md:text-sm">
                    cutroom Basic
                  </th>
                  <th className="p-4 text-xs font-black tracking-widest text-[#5c5c56] uppercase md:p-5 md:text-sm">
                    Frame.io Pro
                  </th>
                </tr>
              </thead>
              <tbody className="[&_td]:p-4 [&_td]:align-top md:[&_td]:p-5 [&_tr]:border-b [&_tr]:border-[#d8d8d0] [&_tr:last-child]:border-b-0">
                <tr>
                  <td className="font-bold">Price</td>
                  <td>${BASIC_PLAN.priceUsd}/mo flat</td>
                  <td>${FRAMEIO_PRO.pricePerMemberUsd}/member</td>
                </tr>
                <tr>
                  <td className="font-bold">Members</td>
                  <td>Unlimited</td>
                  <td>Up to {FRAMEIO_PRO.maxMembers}</td>
                </tr>
                <tr>
                  <td className="font-bold">Storage</td>
                  <td>{BASIC_PLAN.storage.replace(" ", "\u00a0")} shared</td>
                  <td>{FRAMEIO_PRO.storagePerMemberTb}&nbsp;TB per&nbsp;member</td>
                </tr>
              </tbody>
            </table>
            <p className="border-t-2 border-[#1a1a1a] p-4 text-xs leading-relaxed text-[#3a3a36] md:p-5 md:text-sm">
              Prices per month. Frame.io Pro as listed on frame.io/pricing in December 2026.{" "}
              <a href="#pricing" className="font-bold text-[#1a1a1a] underline underline-offset-2">
                Need more space? Pro ({PRO_PLAN.storage}) and Studio ({STUDIO_PLAN.storage}) are
                flat team prices too.
              </a>
            </p>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section
        id="pricing"
        className="scroll-mt-16 border-b-2 border-[#1a1a1a] bg-[#e8e8e0] py-16 md:py-28"
      >
        <div className="mx-auto max-w-7xl px-4 md:px-10">
          <SectionTitle>Pricing.</SectionTitle>
          <PlanCards />
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-[#f0f0e8] px-4 py-20 md:py-32">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-6 text-6xl leading-[0.85] font-black tracking-tighter uppercase md:text-8xl">
            Start now.
          </h2>
          <p className="mb-10 text-base text-[#1a1a1a] md:text-lg">{REASSURANCE}</p>
          <Link
            to="/sign-up"
            className={`${primaryButton} px-8 py-5 text-base shadow-[8px_8px_0px_0px_var(--shadow-color)] md:px-12 md:py-6 md:text-xl`}
          >
            {TRIAL_CTA} →
          </Link>
        </div>
      </section>

      <MarketingFooter />

      {/* JSON-LD Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: "cutroom",
            description:
              "Video review and collaboration for creative teams. Frame-accurate comments, unlimited members, one flat price for the whole team.",
            url: "https://cutroom.devcrowd.it",
            applicationCategory: "MultimediaApplication",
            operatingSystem: "Web, Windows, macOS, Linux",
            offers: PLANS.map((plan) => ({
              "@type": "Offer",
              name: plan.name,
              price: plan.priceUsd.toFixed(2),
              priceCurrency: "USD",
              description: `Unlimited members, unlimited projects, ${plan.storage} storage`,
            })),
          }),
        }}
      />
    </div>
  );
}
