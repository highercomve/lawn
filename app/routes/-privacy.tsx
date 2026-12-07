import type { ReactNode } from "react";
import { MarketingLayout } from "@/components/MarketingLayout";

const UPDATED = "December 7, 2026";
const CONTACT = "support@devcrowd.it";

const sections: Array<{ id: string; title: string }> = [
  { id: "who", title: "Who we are" },
  { id: "collect", title: "What we collect" },
  { id: "use", title: "How we use it" },
  { id: "services", title: "Services that handle your data" },
  { id: "desktop", title: "The desktop app" },
  { id: "cookies", title: "Cookies and local storage" },
  { id: "retention", title: "How long we keep it" },
  { id: "choices", title: "Your choices" },
  { id: "children", title: "Children" },
  { id: "changes", title: "Changes to this policy" },
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-t-2 border-[#1a1a1a] py-10">
      <h2 className="mb-6 text-2xl leading-tight font-black tracking-tight uppercase md:text-3xl">
        {title}
      </h2>
      <div className="space-y-4 font-sans text-base leading-relaxed [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-2">
        {children}
      </div>
    </section>
  );
}

function Mail() {
  return (
    <a href={`mailto:${CONTACT}`} className="font-bold underline underline-offset-4">
      {CONTACT}
    </a>
  );
}

export default function PrivacyPage() {
  return (
    <MarketingLayout>
      <header className="border-b-2 border-[#1a1a1a] bg-[var(--background)] px-6 pt-16 pb-12 md:pt-24 md:pb-16">
        <div className="mx-auto max-w-3xl">
          <p className="mb-6 text-sm font-black tracking-widest text-[#888] uppercase">Legal</p>
          <h1 className="text-5xl leading-[0.9] font-black tracking-tighter uppercase md:text-7xl">
            Privacy policy
          </h1>
          <p className="mt-8 max-w-[60ch] font-sans text-xl leading-snug font-bold">
            What cutroom collects, why, who else handles it, and how to have it deleted. In short:
            we use your data to run cutroom for you, we don't sell it, and we don't track you for
            advertising.
          </p>
          <p className="mt-6 text-sm font-bold tracking-wider text-[#888] uppercase">
            Last updated {UPDATED}
          </p>
        </div>
      </header>

      <div className="bg-[var(--background)] px-6 py-12 md:py-16">
        <div className="mx-auto max-w-3xl">
          <nav aria-label="Contents" className="mb-6">
            <ol className="grid gap-1 text-sm font-bold sm:grid-cols-2">
              {sections.map((s, i) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="underline-offset-4 hover:underline">
                    {String(i + 1).padStart(2, "0")} {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <Section id="who" title="Who we are">
            <p>
              cutroom (cutroom.devcrowd.it, and the cutroom desktop app) is built and run by
              DevCrowdIT. For anything about your data, write to <Mail />.
            </p>
          </Section>

          <Section id="collect" title="What we collect">
            <ul>
              <li>
                <strong>Your account:</strong> your name, email address and profile picture, from
                signing in.
              </li>
              <li>
                <strong>What you put in cutroom:</strong> teams, projects, the videos and files you
                upload, comments, and the names and email addresses of the people you invite.
              </li>
              <li>
                <strong>Reviewers on a share link:</strong> the name a reviewer types and the
                comments they leave. They don't need an account.
              </li>
              <li>
                <strong>Billing:</strong> your plan and the subscription's reference. Card details
                go to our payment provider, never to us.
              </li>
              <li>
                <strong>Desktop app and API keys:</strong> the name of each computer signed in to
                your account, when it was last used, and the names of the API keys you create. We
                keep only a fingerprint (hash) of each key, not the key itself.
              </li>
              <li>
                <strong>How you found cutroom and how far you've got:</strong> when you sign up we
                record the page you first landed on, the site that linked you there and any campaign
                tag in that link (such as <code>?ref=</code>), whether you signed up on a phone or a
                computer, and when you last opened the dashboard. We also note when your team
                reaches each step of getting started, such as its first upload or first client
                comment.
              </li>
              <li>
                <strong>Server logs:</strong> like any website, our server records requests (IP
                address, time, page, browser) to keep cutroom running and secure.
              </li>
            </ul>
          </Section>

          <Section id="use" title="How we use it">
            <ul>
              <li>
                To run cutroom: store and play your videos, show comments, and let the people you
                invite join your team.
              </li>
              <li>To bill your team and answer your support requests.</li>
              <li>
                To help you get started: a few short emails with tips when you seem stuck on a step,
                such as a trial that is about to end. Every one has an unsubscribe link.
              </li>
              <li>To see which pages and links bring people to cutroom.</li>
              <li>To keep cutroom secure and to find and fix problems.</li>
            </ul>
            <p>
              We don't sell your data, we don't show ads, and we don't use analytics or advertising
              trackers. Your videos and comments are visible only to your team and to the people you
              share them with.
            </p>
          </Section>

          <Section id="services" title="Services that handle your data">
            <p>cutroom relies on these companies, each for one job:</p>
            <ul>
              <li>
                <strong>Clerk:</strong> sign-in and accounts (your name, email and profile picture).
              </li>
              <li>
                <strong>Polar:</strong> checkout and payments for paid plans.
              </li>
              <li>
                <strong>Backblaze B2:</strong> storage for the videos and files you upload.
              </li>
              <li>
                <strong>Chunkify:</strong> converts uploaded videos so they play smoothly in the
                browser.
              </li>
              <li>
                <strong>Resend:</strong> sends cutroom's emails (your email address, name and the
                message).
              </li>
              <li>
                <strong>DigitalOcean:</strong> the server that runs cutroom and its database.
              </li>
              <li>
                <strong>GitHub:</strong> hosts the desktop app's downloads and update information.
              </li>
              <li>
                <strong>Microsoft Store:</strong> if you install the desktop app from it, Microsoft
                delivers the app and its updates.
              </li>
            </ul>
          </Section>

          <Section id="desktop" title="The desktop app">
            <ul>
              <li>
                It signs in by asking you to approve a code in your browser, so it never sees your
                password. It keeps its sign-in in a file in the app's data folder on your computer
                and deletes it when you sign out.
              </li>
              <li>
                It connects only to cutroom and to the storage links cutroom gives it for uploads
                and downloads. It reads and writes files on your computer only in the folders you
                pick.
              </li>
              <li>
                To check for updates it downloads the latest release information from GitHub, a few
                times a day. You can turn this off under Account. A copy installed from the
                Microsoft Store doesn't check: the Store updates it.
              </li>
              <li>
                Its notifications are shown by your computer; nothing extra is sent anywhere. You
                can sign out a computer at any time from Settings, Desktop apps on the website.
              </li>
            </ul>
          </Section>

          <Section id="cookies" title="Cookies and local storage">
            <p>
              cutroom uses cookies only to keep you signed in. Your browser also remembers a few
              preferences, such as light or dark mode, in its local storage, along with the first
              cutroom page you visited and the site that sent you, until you sign up. There are no
              advertising or tracking cookies.
            </p>
          </Section>

          <Section id="retention" title="How long we keep it">
            <p>
              We keep your data while your account and teams exist. When you delete a video, a file
              or a team, its uploads are removed from storage and its comments and share links are
              deleted. Billing records are kept as long as the law requires.
            </p>
          </Section>

          <Section id="choices" title="Your choices">
            <p>
              You can ask us for a copy of your data, to correct it, or to delete your account and
              everything in it. Write to <Mail /> from the email address on your account and we'll
              reply within 30 days. You can export a video's comments as a CSV at any time.
            </p>
          </Section>

          <Section id="children" title="Children">
            <p>
              cutroom is a work tool and isn't meant for children under 13. We don't knowingly
              collect their data; if you think a child has signed up, write to <Mail /> and we'll
              delete the account.
            </p>
          </Section>

          <Section id="changes" title="Changes to this policy">
            <p>
              When this policy changes we update it here and change the date at the top. If a change
              affects how we use data you've already given us, we'll tell you by email before it
              takes effect.
            </p>
          </Section>
        </div>
      </div>
    </MarketingLayout>
  );
}
