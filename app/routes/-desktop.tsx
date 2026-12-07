import { Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { MarketingLayout } from "@/components/MarketingLayout";

const REPO = "https://github.com/highercomve/lawn";
// Fixed-name copies of each installer, published with every release
// (.github/workflows/desktop-release.yml), so these always fetch the newest one.
const latest = (file: string) => `${REPO}/releases/latest/download/${file}`;
const RELEASES = `${REPO}/releases/latest`;

// The Windows app in the Microsoft Store (Store ID 9P3HS5M57WQN). Set live
// to true once Partner Center has published it: until then the page is gone
// (HTTP 410) and the card shows the installer only.
const MICROSOFT_STORE = { live: true, url: "https://apps.microsoft.com/detail/9P3HS5M57WQN" };

type Download = { label: string; file: string; note: string };
type StoreLink = { label: string; href: string; note: string };

const platforms: Array<{
  id: string;
  name: string;
  needs: string;
  primary: Download;
  more?: Download[];
  /** Shown above `primary`, which becomes the second choice. */
  store?: StoreLink;
}> = [
  {
    id: "windows",
    name: "Windows",
    needs: "Windows 10 or 11, 64-bit",
    primary: {
      label: "Download for Windows",
      file: "cutroom-windows-x86_64-setup.exe",
      note: "Installer (.exe). Installs for your user, no admin rights needed.",
    },
    store: MICROSOFT_STORE.live
      ? {
          label: "Get it from Microsoft Store",
          href: MICROSOFT_STORE.url,
          note: "Signed by Microsoft, so Windows doesn't warn you, and the Store keeps it up to date.",
        }
      : undefined,
  },
  {
    id: "macos",
    name: "macOS",
    needs: "Apple silicon (M1 or newer)",
    primary: {
      label: "Download for macOS",
      file: "cutroom-macos-arm64.dmg",
      note: "Disk image (.dmg). Intel Macs are not supported yet.",
    },
  },
  {
    id: "linux",
    name: "Linux",
    needs: "x86_64 with GTK 4.12 or newer",
    primary: {
      label: "Download AppImage",
      file: "cutroom-linux-x86_64.AppImage",
      note: "Runs on most distributions and updates itself.",
    },
    more: [
      {
        label: ".deb",
        file: "cutroom-linux-amd64.deb",
        note: "Debian, Ubuntu",
      },
      {
        label: ".rpm",
        file: "cutroom-linux-x86_64.rpm",
        note: "Fedora, openSUSE",
      },
    ],
  },
];

const features = [
  {
    id: "01",
    title: "REVIEW IN THE APP",
    description:
      "Play each cut with its notes beside it. Add a note at the moment you paused, reply, resolve, switch versions and set the review status. Markers on the timeline show where every note is.",
  },
  {
    id: "02",
    title: "COMMENT INBOX",
    description:
      "Every open note on your videos, across all your projects, in one list. A notification when a new one arrives, even with the window closed: cutroom stays in the tray.",
  },
  {
    id: "03",
    title: "PROJECTS AND FILES",
    description:
      "Create, rename and delete projects. Preview a project's pictures, text and videos, open them in another app, upload files, folders and new cuts, or download a whole folder.",
  },
];

type Release = { version: string; date: string } | null;

/**
 * The release line as the server knows it: nginx replaces the SSI comment
 * below with "Version X · date" from Convex (desktopRelease.ts) when it serves
 * the prerendered page, so the newest version shows without a redeploy.
 * Hydration leaves that HTML alone. Where nothing fills it (client-side
 * navigation, a host without SSI) the span is empty and shows the fallback.
 */
function ServerReleaseLine() {
  return (
    <span
      className="px-4 text-sm font-bold tracking-wider text-[#888] uppercase empty:before:content-['Free_with_your_cutroom_account']"
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: '<!--# include virtual="/_desktop-release" -->' }}
    />
  );
}

/** The newest release's version, from GitHub. The page works without it. */
function useLatestRelease(): Release {
  const [release, setRelease] = useState<Release>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("https://api.github.com/repos/highercomve/lawn/releases/latest", {
      signal: ctrl.signal,
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { tag_name?: string; published_at?: string } | null) => {
        if (!data?.tag_name?.startsWith("desktop-v")) return;
        setRelease({
          version: data.tag_name.slice("desktop-v".length),
          date: data.published_at
            ? new Date(data.published_at).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })
            : "",
        });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);
  return release;
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center bg-[#1a1a1a] text-sm font-black text-[#f0f0e8]">
        {n}
      </span>
      <div className="pt-1 text-base leading-relaxed font-medium">{children}</div>
    </li>
  );
}

function Code({ children }: { children: ReactNode }) {
  return (
    <code className="block overflow-x-auto border-2 border-[#1a1a1a] bg-[#1a1a1a] px-4 py-3 text-sm whitespace-pre text-[#f0f0e8]">
      {children}
    </code>
  );
}

export default function DesktopPage() {
  const release = useLatestRelease();

  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[#1a1a1a] bg-[var(--background)] px-6 py-20 md:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="mb-6 flex flex-wrap items-center gap-3 text-sm font-bold tracking-widest uppercase">
            <span className="text-[#888]">DESKTOP APP</span>
            <span className="border-2 border-[#1a1a1a] px-2 py-0.5 text-xs text-[#2d5a2d]">
              PREVIEW
            </span>
          </div>
          <h1 className="mb-8 text-5xl leading-[0.85] font-black tracking-tighter uppercase md:text-7xl lg:text-8xl">
            YOUR NOTES AND FILES, ON YOUR DESKTOP.
          </h1>
          <p className="mb-6 max-w-3xl text-xl font-medium text-[#888] md:text-2xl">
            The cutroom desktop app puts your comment inbox and project drives on Windows, macOS and
            Linux. It signs in to your cutroom account and lives in the tray, so you hear about a
            new note without keeping a tab open.
          </p>
          <p className="mb-12 max-w-3xl text-base leading-relaxed font-medium">
            It's a preview: expect rough edges and frequent updates. The app updates itself, so you
            get each fix without downloading it again.
          </p>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <a
              href="#download"
              className="border-2 border-[#1a1a1a] bg-[#1a1a1a] px-8 py-4 text-center text-lg font-black tracking-wider text-[#f0f0e8] uppercase shadow-[6px_6px_0px_0px_var(--shadow-color)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:bg-[#2d5a2d] hover:shadow-[4px_4px_0px_0px_var(--shadow-color)]"
            >
              DOWNLOAD
            </a>
            {release ? (
              <span className="px-4 text-sm font-bold tracking-wider text-[#888] uppercase">
                {`Version ${release.version}${release.date ? ` · ${release.date}` : ""}`}
              </span>
            ) : (
              <ServerReleaseLine />
            )}
          </div>
        </div>
      </section>

      {/* Screenshot */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] px-6 py-16 md:py-24">
        <figure className="mx-auto max-w-5xl">
          <img
            src="/desktop-inbox.png"
            width={1180}
            height={760}
            alt="The cutroom desktop app showing the comment inbox: three open notes with their timecodes, each with buttons to mark it resolved, reply, or open it in the browser."
            className="h-auto w-full border-2 border-[#1a1a1a] shadow-[12px_12px_0px_0px_var(--shadow-color)]"
          />
          <figcaption className="mt-6 text-sm font-medium text-[#888]">
            The comment inbox, with example notes.
          </figcaption>
        </figure>
      </section>

      {/* Features */}
      <section className="border-b-2 border-[#1a1a1a] bg-[var(--background)] px-6 py-20 md:py-28">
        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-8 md:grid-cols-3">
          {features.map((f) => (
            <div key={f.id} className="border-2 border-[#1a1a1a] bg-[#f0f0e8]">
              <div className="border-b-2 border-[#1a1a1a] px-6 py-4 text-sm font-black text-[#888]">
                /{f.id}
              </div>
              <div className="p-6 md:p-8">
                <h2 className="mb-4 text-2xl leading-tight font-black tracking-tight uppercase">
                  {f.title}
                </h2>
                <p className="text-base leading-relaxed font-medium">{f.description}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Downloads */}
      <section
        id="download"
        className="scroll-mt-16 border-b-2 border-[#1a1a1a] bg-[#e8e8e0] px-6 py-20 md:py-28"
      >
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-4 text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
            DOWNLOAD.
          </h2>
          <p className="mb-12 max-w-2xl text-lg font-medium text-[#888]">
            These links always fetch the newest version. You need a cutroom account to sign in; the
            app asks you to approve a code in your browser, so it never sees your password.
          </p>
          <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
            {platforms.map((p) => (
              <div
                key={p.id}
                className="flex flex-col border-2 border-[#1a1a1a] bg-[#f0f0e8] shadow-[8px_8px_0px_0px_var(--shadow-color)]"
              >
                <div className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] p-6 text-[#f0f0e8]">
                  <h3 className="text-3xl font-black tracking-tighter uppercase">{p.name}</h3>
                  <p className="mt-1 text-sm font-bold text-[#888]">{p.needs}</p>
                </div>
                <div className="flex flex-grow flex-col gap-4 p-6">
                  {p.store && (
                    <>
                      <a
                        href={p.store.href}
                        className="border-2 border-[#1a1a1a] bg-[#2d5a2d] px-4 py-3 text-center font-black tracking-wider text-[#f0f0e8] uppercase transition-colors hover:bg-[#3a6a3a]"
                      >
                        {p.store.label}
                      </a>
                      <p className="text-sm leading-relaxed font-medium">{p.store.note}</p>
                    </>
                  )}
                  <a
                    href={latest(p.primary.file)}
                    className={
                      p.store
                        ? "border-2 border-[#1a1a1a] px-4 py-3 text-center font-black tracking-wider uppercase transition-colors hover:bg-[#e8e8e0]"
                        : "border-2 border-[#1a1a1a] bg-[#2d5a2d] px-4 py-3 text-center font-black tracking-wider text-[#f0f0e8] uppercase transition-colors hover:bg-[#3a6a3a]"
                    }
                  >
                    {p.store ? "Or download the installer" : p.primary.label}
                  </a>
                  <p className="text-sm leading-relaxed font-medium">{p.primary.note}</p>
                  {p.more && (
                    <p className="text-sm font-medium">
                      Also as{" "}
                      {p.more.map((m, i) => (
                        <span key={m.file}>
                          {i > 0 && " or "}
                          <a
                            href={latest(m.file)}
                            className="font-bold underline underline-offset-4"
                          >
                            {m.label}
                          </a>{" "}
                          <span className="text-[#888]">({m.note})</span>
                        </span>
                      ))}
                      .
                    </p>
                  )}
                  <a
                    href={`#first-launch-${p.id}`}
                    className="mt-auto text-sm font-bold underline underline-offset-4"
                  >
                    First launch on {p.name}
                  </a>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-10 text-sm font-medium text-[#888]">
            Every file, checksums and release notes:{" "}
            <a href={RELEASES} className="font-bold text-[#1a1a1a] underline underline-offset-4">
              GitHub releases
            </a>
            .
          </p>
        </div>
      </section>

      {/* First launch */}
      <section className="border-b-2 border-[#1a1a1a] bg-[var(--background)] px-6 py-20 md:py-28">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-4 text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
            FIRST LAUNCH.
          </h2>
          <p className="mb-16 max-w-2xl text-lg font-medium text-[#888]">
            During the preview the app isn't signed with a Windows or Apple developer certificate
            yet, so both systems warn you the first time you open it. Here's how to get past the
            warning. You only do this once; updates don't ask again.
          </p>

          <div id="first-launch-windows" className="mb-16 scroll-mt-20">
            <h3 className="mb-6 border-b-2 border-[#1a1a1a] pb-3 text-2xl font-black tracking-tight uppercase md:text-3xl">
              Windows
            </h3>
            {MICROSOFT_STORE.live && (
              <p className="mb-6 text-base leading-relaxed font-medium">
                From the{" "}
                <a href={MICROSOFT_STORE.url} className="font-bold underline underline-offset-4">
                  Microsoft Store
                </a>{" "}
                there's nothing to get past: click <strong>Get</strong> and open Cutroom from the
                Start menu. These steps are for the installer:
              </p>
            )}
            <ol className="space-y-5">
              <Step n={1}>
                Run <strong>cutroom-windows-x86_64-setup.exe</strong>.
              </Step>
              <Step n={2}>
                Windows shows a blue <strong>"Windows protected your PC"</strong> screen. Click{" "}
                <strong>More info</strong>, then <strong>Run anyway</strong>.
              </Step>
              <Step n={3}>
                The installer finishes on its own. Open <strong>Cutroom</strong> from the Start
                menu.
              </Step>
            </ol>
            <p className="mt-6 text-sm leading-relaxed font-medium text-[#888]">
              Your browser may also say the file "isn't commonly downloaded". In Edge, open the
              downloads list, choose <strong>…</strong> next to the file, then <strong>Keep</strong>
              .
            </p>
          </div>

          <div id="first-launch-macos" className="mb-16 scroll-mt-20">
            <h3 className="mb-6 border-b-2 border-[#1a1a1a] pb-3 text-2xl font-black tracking-tight uppercase md:text-3xl">
              macOS
            </h3>
            <ol className="space-y-5">
              <Step n={1}>
                Open <strong>cutroom-macos-arm64.dmg</strong> and drag <strong>Cutroom</strong> to
                your Applications folder.
              </Step>
              <Step n={2}>
                Open Cutroom. macOS says it can't verify the app is free of malware. Click{" "}
                <strong>Done</strong>.
              </Step>
              <Step n={3}>
                Open <strong>System Settings</strong>, then <strong>Privacy &amp; Security</strong>.
                Scroll down to the message about Cutroom and click <strong>Open Anyway</strong>,
                then confirm with your password.
              </Step>
            </ol>
            <p className="mt-6 text-sm leading-relaxed font-medium text-[#888]">
              On macOS 14 Sonoma or older you can instead Control-click Cutroom in Applications and
              choose <strong>Open</strong>. If macOS says the app "is damaged and can't be opened",
              run this in Terminal and open it again:
            </p>
            <div className="mt-4">
              <Code>xattr -dr com.apple.quarantine /Applications/Cutroom.app</Code>
            </div>
          </div>

          <div id="first-launch-linux" className="scroll-mt-20">
            <h3 className="mb-6 border-b-2 border-[#1a1a1a] pb-3 text-2xl font-black tracking-tight uppercase md:text-3xl">
              Linux
            </h3>
            <p className="mb-4 text-base leading-relaxed font-medium">
              Make the AppImage executable and run it:
            </p>
            <Code>{`chmod +x cutroom-linux-x86_64.AppImage\n./cutroom-linux-x86_64.AppImage`}</Code>
            <p className="mt-6 mb-4 text-base leading-relaxed font-medium">
              Or install a package. These are updated by your package manager when you download a
              newer one, not by the app:
            </p>
            <Code>{`sudo apt install ./cutroom-linux-amd64.deb     # Debian, Ubuntu\nsudo dnf install ./cutroom-linux-x86_64.rpm    # Fedora`}</Code>
          </div>
        </div>
      </section>

      {/* Updates */}
      <section className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] px-6 py-20 text-[#f0f0e8] md:py-28">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-6 text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl">
            IT UPDATES ITSELF.
          </h2>
          <p className="max-w-2xl text-lg leading-relaxed font-medium text-[#f0f0e8]/80">
            The app checks for a new version a few times a day and shows <strong>New</strong> next
            to Account when one is ready. Every update is signed, and the app refuses one whose
            signature doesn't match. You can check by hand, or turn the automatic checks off, under
            Account.
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-[var(--background)] px-6 py-28">
        <div className="mx-auto flex max-w-4xl flex-col items-center text-center">
          <h2 className="mb-6 text-5xl leading-[0.85] font-black tracking-tighter uppercase md:text-7xl">
            NO ACCOUNT YET?
          </h2>
          <p className="mb-12 max-w-xl text-xl font-medium text-[#888]">
            The desktop app works with any cutroom plan. 7-day free trial, cancel anytime.
          </p>
          <Link
            to="/sign-up"
            className="border-2 border-[#1a1a1a] bg-[#1a1a1a] px-12 py-6 text-2xl font-black tracking-wider text-[#f0f0e8] uppercase shadow-[12px_12px_0px_0px_var(--shadow-accent)] transition-colors hover:translate-x-[2px] hover:translate-y-[2px] hover:border-[#2d5a2d] hover:bg-[#2d5a2d] hover:shadow-[8px_8px_0px_0px_var(--shadow-accent)]"
          >
            START FREE TRIAL
          </Link>
        </div>
      </section>
    </MarketingLayout>
  );
}
