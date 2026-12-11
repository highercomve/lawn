import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { GuideLayout, type GuideRelatedLink, type GuideTocItem } from "@/components/GuideLayout";
import type { GuideFaq } from "@/lib/guideSeo";
import { TRIAL_DAYS } from "@/lib/plans";

export const RESOLVE_GUIDE = {
  title: "Frame.io alternative for DaVinci Resolve",
  description:
    "Frame.io V4 doesn't support DaVinci Resolve. Which review tools do, and an honest cutroom workflow: export from Deliver, share a link, export notes as CSV, and work through them next to your timeline.",
  path: "/guides/frameio-alternative-davinci-resolve",
} as const;

const SOURCES = {
  v4Guide:
    "https://help.frame.io/en/articles/11534393-what-to-expect-when-updating-to-v4-a-comprehensive-guide-for-updating-your-account-on-a-free-pro-or-team-plan",
  edl: "https://help.frame.io/en/articles/4128691-import-comments-into-resolve-with-edl",
  krock: "https://krock.io/davinci-resolve-studio-integration/",
  dropboxReplay: "https://www.dropbox.com/replay",
  dropbox: "https://help.dropbox.com/integrations/dropbox-replay-davinci-resolve",
  kollaborate: "https://www.kollaborate.tv/features",
  blackmagic: "https://www.blackmagicdesign.com/products/davinciresolve",
} as const;

export const RESOLVE_FAQS: ReadonlyArray<GuideFaq> = [
  {
    q: "Does Frame.io work with DaVinci Resolve?",
    a: "Only in a limited way. As of December 2026, Frame.io's help center says DaVinci Resolve will not be supported in Frame.io V4, and that you can still upload assets to Resolve and import Frame.io comments in EDL format. The native Resolve integration was built for Frame.io Legacy (V3) and works only on Resolve 16 Studio and 17 Studio.",
  },
  {
    q: "Does cutroom have a DaVinci Resolve plugin?",
    a: "No. cutroom has no plugin or integration with Resolve, Premiere or Final Cut. You export from Resolve's Deliver page, upload the file in a browser, and bring the notes back as a CSV file with the columns Timestamp and Comment.",
  },
  {
    q: "Can I import cutroom's CSV into Resolve as markers?",
    a: "Not directly. Resolve's marker import takes an EDL, and cutroom exports a CSV. You can read the CSV next to your timeline and add markers by hand, or jump to each timecode and work through the list. If automatic markers are important to you, use a tool that exports a marker EDL or has a Resolve plugin.",
  },
  {
    q: "Do I need Resolve Studio for this workflow?",
    a: "Not for cutroom. The workflow uses only an exported file, so any version of Resolve that can render an H.264 MP4 will do. Some of the alternatives, such as the Krock and Dropbox Replay integrations, are for Resolve Studio.",
  },
  {
    q: "Why do the CSV timestamps look off in my timeline?",
    a: "The review file starts at 0:00, but a Resolve timeline often starts at 01:00:00:00. Add the timeline's start timecode to each timestamp. A note at 1:23 on a timeline that starts at 01:00:00:00 sits at 01:01:23:00. Timestamps are rounded down to the whole second.",
  },
];

const toc: ReadonlyArray<GuideTocItem> = [
  { id: "the-problem", label: "The problem" },
  { id: "options", label: "Your options" },
  { id: "workflow", label: "A cutroom workflow for Resolve" },
  { id: "export-settings", label: "Resolve export settings for review" },
  { id: "which-to-pick", label: "Which one to pick" },
];

const related: ReadonlyArray<GuideRelatedLink> = [
  {
    to: "/guides/send-video-to-client-for-review",
    title: "How to send a video to a client for review",
    description: "Feedback or delivery, what to export, and a message template.",
  },
  {
    to: "/tools/frameio-cost-calculator",
    title: "Frame.io cost calculator",
    description: "Price per user and storage, compared with cutroom.",
  },
  {
    to: "/compare/frameio",
    title: "cutroom vs Frame.io",
    description: "A side-by-side of both tools, including where Frame.io wins.",
  },
  {
    to: "/for/video-editors",
    title: "cutroom for video editors",
    description: "How freelancers and small teams use it day to day.",
  },
];

function Source({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export default function ResolveGuide() {
  return (
    <GuideLayout
      title="Frame.io alternative for DaVinci Resolve"
      summary="Frame.io V4 does not support DaVinci Resolve. This guide says exactly what Frame.io's own help center states, lists the review tools that do connect to Resolve, and walks through a plain workflow with cutroom, including what it can't do."
      toc={toc}
      faqs={RESOLVE_FAQS}
      related={related}
    >
      <h2 id="the-problem">The problem</h2>
      <p>
        If you cut or grade in DaVinci Resolve and your clients review in Frame.io, the setup you
        remember may not exist anymore. Here is what Frame.io's own pages say, as of December 2026.
      </p>
      <ul>
        <li>
          In its <Source href={SOURCES.v4Guide}>guide to updating to V4</Source>, Frame.io writes
          that "DaVinci Resolve will not be supported in Frame.io V4". It adds that users can still
          upload their assets to Resolve and import Frame.io comments in EDL format.
        </li>
        <li>
          In its article on{" "}
          <Source href={SOURCES.edl}>importing comments into Resolve with EDL</Source>, Frame.io
          says Blackmagic Design built a native Frame.io Legacy (V3) integration that is only
          available on Resolve 16 Studio and 17 Studio. Later versions and the free version of
          Resolve are not supported.
        </li>
      </ul>
      <p>
        So the Resolve panel is a Legacy feature, tied to two old Studio versions. What still works
        is the EDL route. You open an asset in Frame.io, choose the Resolve (EDL) option in the
        comments menu, and in Resolve use Timelines, Import, Timelines Markers from EDL.
      </p>
      <p>
        That is a real way to get comments onto a timeline. It is also the only Resolve path
        Frame.io describes for V4, so plan around it if you are choosing a review tool today.
      </p>

      <h2 id="options">Your options</h2>
      <h3>Tools that connect to Resolve</h3>
      <p>
        A few tools offer some form of Resolve connection. Each of these descriptions comes from the
        vendor's own page, so check the details for your version of Resolve before you commit.
      </p>
      <table>
        <thead>
          <tr>
            <th>Tool</th>
            <th>What it does with Resolve</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <Source href={SOURCES.edl}>Frame.io</Source>
            </td>
            <td>
              Native panel on Frame.io Legacy only, for Resolve 16 and 17 Studio. On V4, comments
              can still be imported into Resolve as an EDL.
            </td>
          </tr>
          <tr>
            <td>
              <Source href={SOURCES.krock}>Krock.io</Source>
            </td>
            <td>
              A plugin for DaVinci Resolve Studio. Krock says comments sync with your timeline.
            </td>
          </tr>
          <tr>
            <td>
              <Source href={SOURCES.dropbox}>Dropbox Replay</Source>
            </td>
            <td>
              For Resolve Studio. You upload from Resolve's Deliver page, either as a new project or
              as a new version. Replay is a{" "}
              <Source href={SOURCES.dropboxReplay}>paid add-on</Source> to Dropbox plans.
            </td>
          </tr>
          <tr>
            <td>
              <Source href={SOURCES.kollaborate}>Kollaborate</Source>
            </td>
            <td>
              Exports comments to Resolve through its Marker Import tool, and imports comments back
              from Resolve marker EDLs.
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        If an in-app panel or automatic markers matter more to you than anything else, start with
        this list. They solve a problem that cutroom does not.
      </p>
      <h3>A browser review tool and a simple notes workflow</h3>
      <p>
        The other option is to leave Resolve out of the loop. You export a file, the client reviews
        it in a browser, and you take their notes back to the timeline yourself. No plugin to break
        when Resolve updates, and it works with the free version of Resolve and any other editor you
        pick up later. The cost is a few minutes of manual work per round. That is the workflow
        cutroom is built for.
      </p>

      <h2 id="workflow">A cutroom workflow for Resolve</h2>
      <p>
        <strong>Be clear about what this is.</strong> cutroom has no plugin or integration with
        DaVinci Resolve, Premiere or Final Cut. Notes come back as a CSV file, and that CSV does not
        import into Resolve as markers. You read it next to your timeline and move through it
        yourself.
      </p>
      <ol>
        <li>
          <strong>Render a review copy from the Deliver page.</strong> Use the settings in the next
          section, and render the entire timeline so that 0:00 in the review is the first frame of
          your timeline.
        </li>
        <li>
          <strong>Upload it to a cutroom project.</strong> Each project has a drive for footage and
          files. Uploads are processed into streaming video in the background, so wait for the video
          to play before you share it.
        </li>
        <li>
          <strong>Share a link.</strong> Open the video, click Share, and create a link. You can add
          a password and set an expiry of never, 1 day, 7 days or 30 days. Downloads are off for
          share links.
        </li>
        <li>
          <strong>The client comments on frames.</strong> They open the link in a browser with no
          account, pause the video where they want a change, type their name (it is required) and
          write the note. Each note is pinned to that point on the timeline and shown as a numbered
          marker.
        </li>
        <li>
          <strong>Review the notes and export them.</strong> You see every note on the timeline.
          Reply to notes and mark them resolved as you go. Click Export CSV to download them as a
          file with the columns "Timestamp,Comment". Timestamps are minutes and seconds, such as
          1:23, and replies appear as "Reply: ...".
        </li>
        <li>
          <strong>Bring the notes back to Resolve.</strong> Open the CSV in a spreadsheet or a text
          editor and keep it beside your timeline. Then work through it by one of two methods.
        </li>
      </ol>
      <h3>Method 1: jump by timecode</h3>
      <p>
        Click the timecode field above Resolve's viewer and type the time. The review file starts at
        0:00, but a Resolve timeline often starts at 01:00:00:00, so add your timeline's start
        timecode first. To check it, right-click the timeline in the Media Pool and look under
        Timelines, Starting Timecode.
      </p>
      <table>
        <thead>
          <tr>
            <th>Timestamp in CSV</th>
            <th>Timeline starts at</th>
            <th>Jump to</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1:23</td>
            <td>01:00:00:00</td>
            <td>01:01:23:00</td>
          </tr>
          <tr>
            <td>0:07</td>
            <td>01:00:00:00</td>
            <td>01:00:07:00</td>
          </tr>
          <tr>
            <td>12:40</td>
            <td>00:00:00:00</td>
            <td>00:12:40:00</td>
          </tr>
        </tbody>
      </table>
      <p>
        The CSV rounds each timestamp down to the whole second, so the moment the client meant is
        somewhere in that second. Step forward a few frames to find it, or check the numbered marker
        in cutroom. Past an hour the minutes keep counting, so 65:30 is 1 hour, 5 minutes, 30
        seconds.
      </p>
      <h3>Method 2: add markers by hand</h3>
      <p>
        Park the playhead at each timestamp and add a marker with the note in its text. This takes
        longer, but you end up with markers on the timeline that you can check off, and they stay
        with the project file after the review is over. For a cut with 15 notes it is a few minutes
        of copying.
      </p>
      <p>
        If the client's notes are mostly short, you can also skip markers. Keep the CSV open, work
        from top to bottom, and mark each note resolved in cutroom when you finish it. The client
        sees your replies on the same page the next time they look.
      </p>
      <p>
        When you render the next cut, upload it as a new version of the same video. Versions of a
        video are kept together in a stack, so the client and you can see where round 2 follows
        round 1.
      </p>

      <h2 id="export-settings">Resolve export settings for review</h2>
      <p>
        Blackmagic describes the <Source href={SOURCES.blackmagic}>Deliver page</Source> as the
        place with total control over encoding options and formats, plus a render queue. Set it up
        once, then save it as a preset so each round uses the same settings.
      </p>
      <table>
        <thead>
          <tr>
            <th>Deliver setting</th>
            <th>Suggestion</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Render</td>
            <td>Entire timeline, as a single clip.</td>
          </tr>
          <tr>
            <td>Format and codec</td>
            <td>MP4, H.264.</td>
          </tr>
          <tr>
            <td>Resolution</td>
            <td>1920 x 1080, or your timeline's aspect ratio at that height.</td>
          </tr>
          <tr>
            <td>Frame rate</td>
            <td>Same as the timeline.</td>
          </tr>
          <tr>
            <td>Quality</td>
            <td>Restrict to about 8,000 to 12,000 Kb/s.</td>
          </tr>
          <tr>
            <td>Audio</td>
            <td>AAC, stereo, 192 kbps or higher.</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <strong>Render the whole timeline.</strong> If you render an In to Out range, 0:00 in the
          review is your In point, and every timestamp shifts. Add that offset to the table above.
        </li>
        <li>
          <strong>Burn in a timecode if the client will quote times.</strong> Resolve's Data Burn-In
          is one way to do it. It is optional, because the review page already shows where each
          comment sits.
        </li>
        <li>
          <strong>Watermark unpaid work.</strong> A small semi-transparent text layer on a top track
          works. Remove it for the final render.
        </li>
        <li>
          <strong>Save a preset.</strong> Name it something like "Client review 1080p" so you do not
          have to set it up again.
        </li>
      </ul>

      <h2 id="which-to-pick">Which one to pick</h2>
      <p>Be honest about what you need.</p>
      <ul>
        <li>
          <strong>You want comments to land on the timeline as markers without hand work.</strong>{" "}
          Use a tool with a Resolve plugin or marker EDL export. Krock.io and Kollaborate describe
          that. Frame.io can still give you an EDL.
        </li>
        <li>
          <strong>You already use Dropbox and have Resolve Studio.</strong> Dropbox Replay uploads
          straight from the Deliver page.
        </li>
        <li>
          <strong>
            You want a flat team price, a client link with no account, and don't mind carrying notes
            across by hand.
          </strong>{" "}
          cutroom fits. It is a flat price per team, with unlimited members: Basic is $9 a month for
          500 GB, Pro is $25 for 2 TB and Studio is $99 for 10 TB. There is a {TRIAL_DAYS}-day free
          trial with no card, and a full refund within 14 days of your first payment.
        </li>
      </ul>
      <p>
        You can try the client side before you decide. The sample review linked at the bottom of
        this page opens the way a client would see it, without an account. To see what Frame.io
        costs for your team size, use the{" "}
        <Link to="/tools/frameio-cost-calculator">Frame.io cost calculator</Link>.
      </p>
    </GuideLayout>
  );
}
