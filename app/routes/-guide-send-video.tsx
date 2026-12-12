import { GuideLayout, type GuideRelatedLink, type GuideTocItem } from "@/components/GuideLayout";
import type { GuideFaq } from "@/lib/guideSeo";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";

const BASIC = PLANS[0];
const PRO = PLANS[1];
const STUDIO = PLANS[PLANS.length - 1];

export const SEND_VIDEO_GUIDE = {
  title: "How to send a video to a client for review",
  description:
    "Send a video to a client and get notes tied to exact frames. When to use a file-transfer tool, why email and Drive previews fall short, what to export, and a message template.",
  path: "/guides/send-video-to-client-for-review",
} as const;

export const SEND_VIDEO_FAQS: ReadonlyArray<GuideFaq> = [
  {
    q: "Can a client leave comments on a video without making an account?",
    a: "Yes, on tools that support open review links. With cutroom the client opens the share link in a browser and doesn't need an account. To comment they type their name, and that name is required. They pause the video, write the note, and it is pinned to that point on the timeline.",
  },
  {
    q: "How big a video can I send by email?",
    a: "Most email providers cap attachments at around 20 to 25 MB, and that limit applies to the encoded message, which is a bit larger than the file. A one-minute 1080p review copy at 10 Mbps is about 75 MB, so even a short cut won't fit. Send a link instead.",
  },
  {
    q: "Should the client be able to download the file?",
    a: "Not for a review. A review copy is a draft, often with a watermark, and the notes are what you want back. Send the final file separately through a file-transfer tool once the work is approved and paid for. On cutroom, downloads are off for share links.",
  },
  {
    q: "How long should a review link stay active?",
    a: "Long enough to cover the round and a little more. For most client work that means 7 days. Use 1 day for a sensitive cut that a client only needs to watch once, and 30 days for slow approval chains. cutroom offers never, 1 day, 7 days and 30 days.",
  },
  {
    q: "Can I use Frame.io, Vimeo or Dropbox Replay instead?",
    a: "Yes. Frame.io, Vimeo and Dropbox Replay all offer review links with comments on the video. The advice in this guide, export a proper review copy, protect the link, collect notes in one place, applies to any of them. Pick the one that fits your pricing, your editing software and your clients.",
  },
];

const toc: ReadonlyArray<GuideTocItem> = [
  { id: "feedback-or-delivery", label: "Do you need feedback or delivery?" },
  { id: "why-attachments-fall-short", label: "Why email and file previews fall short" },
  { id: "what-to-export", label: "What to export for review" },
  { id: "protect-the-link", label: "Protect the link" },
  { id: "the-message", label: "Write the message" },
  { id: "rounds-and-versions", label: "Handle rounds and versions" },
  { id: "in-cutroom", label: "Step by step in cutroom" },
];

const related: ReadonlyArray<GuideRelatedLink> = [
  {
    to: "/guides/video-approval-workflow",
    title: "Video approval workflow for small agencies",
    description: "Assign sign-off, cap revision rounds, and get written approval on the right cut.",
  },
  {
    to: "/guides/frameio-alternative-davinci-resolve",
    title: "Frame.io alternative for DaVinci Resolve",
    description: "A review workflow for editors who grade and cut in Resolve.",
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

export default function SendVideoGuide() {
  return (
    <GuideLayout
      title="How to send a video to a client for review"
      summary="Sending a video for review is a different job from sending a video for delivery. This guide covers when to use which, what to export, how to protect the link, what to write to the client, and how to keep feedback rounds under control."
      toc={toc}
      faqs={SEND_VIDEO_FAQS}
      related={related}
    >
      <p>
        The client asks to see the cut. You export a file, attach it to an email, and it bounces. So
        you upload it somewhere, paste a link, and three days later get a reply that says "the part
        near the end looks off". Which part? How near?
      </p>
      <p>
        That reply is the real problem. Getting the file to the client is easy. Getting back notes
        you can act on is the hard part, and it decides how you send the video.
      </p>

      <h2 id="feedback-or-delivery">Do you need feedback or delivery?</h2>
      <p>Ask one question before you pick a tool: what do I need back from this person?</p>
      <ul>
        <li>
          <strong>Nothing. They just need the file.</strong> This is delivery. The cut is approved,
          or it is raw footage, or it is a final master. Use a file-transfer tool: Dropbox, Google
          Drive, WeTransfer, or a download link from your own storage. These tools are built to move
          big files intact, and they do that job well.
        </li>
        <li>
          <strong>Notes, changes or an approval.</strong> This is review. Use a review link: a page
          where the client watches the video in a browser and comments on it. Frame.io, Vimeo,
          Dropbox Replay and cutroom all work this way.
        </li>
      </ul>
      <p>
        Most real projects need both, at different times. A review link goes out for every round of
        notes. A transfer link goes out once, at the end, with the final files. Mixing them up is
        where trouble starts: a review link is a poor way to hand over a master, and a transfer link
        is a poor way to get notes.
      </p>

      <h2 id="why-attachments-fall-short">Why email and file previews fall short for feedback</h2>
      <p>
        None of these tools is bad. They are built for a different job. For feedback, three things
        go missing.
      </p>
      <h3>Email attachments</h3>
      <p>
        Most providers cap attachments at around 20 to 25 MB. A review copy of a one-minute 1080p
        cut at 10 Mbps is about 75 MB, so even a short spot won't go through. Compress it until it
        fits and the client is judging your edit through blocky, smeared video. Email is fine for
        sending the link and the message. It is not a place for the video.
      </p>
      <h3>Drive and Dropbox previews</h3>
      <p>
        Dropbox and Google Drive store your file well. The preview is another matter. Drive plays a
        re-compressed copy in the browser, so what the client sees is not quite what you exported.
        That matters when the note is about banding in a gradient or crushed shadows.
      </p>
      <h3>WeTransfer and similar services</h3>
      <p>
        These are built to move a file from you to them. The client downloads the file, watches it
        in whatever player they have, and writes notes in an email.
      </p>
      <h3>What all three are missing</h3>
      <p>
        There is no frame-pinned commenting. The client has to write "around 1:12, the logo" and
        hope you land on the same shot. Notes come in a different format from each person, in
        different threads, and you retype them into a to-do list. Review tools exist to fix exactly
        that: the comment is attached to the frame, and the whole list sits in one place.
      </p>

      <h2 id="what-to-export">What to export for review</h2>
      <p>
        Send a review copy, not your master. It should be small enough to stream and good enough
        that a note about picture or sound is a fair note. These settings work for most client
        review:
      </p>
      <table>
        <thead>
          <tr>
            <th>Setting</th>
            <th>Suggestion</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Container and codec</td>
            <td>MP4 with H.264. Every browser and phone plays it.</td>
          </tr>
          <tr>
            <td>Resolution</td>
            <td>1920 x 1080. Keep your project's aspect ratio.</td>
          </tr>
          <tr>
            <td>Frame rate</td>
            <td>Same as the project. Don't convert for review.</td>
          </tr>
          <tr>
            <td>Bitrate</td>
            <td>About 8 to 12 Mbps for 1080p. Higher for fast motion or grain.</td>
          </tr>
          <tr>
            <td>Audio</td>
            <td>AAC, 192 kbps or higher, stereo.</td>
          </tr>
          <tr>
            <td>Color</td>
            <td>Rec. 709. It is the safe default for browsers and phones.</td>
          </tr>
        </tbody>
      </table>
      <p>
        <strong>Burned-in timecode</strong> is optional. It helps when the client quotes a time in
        an email, and it matches the timeline of the review copy. If you use a review tool that
        shows the time of each comment, you can skip it.
      </p>
      <p>
        <strong>A watermark for unpaid work.</strong> If the invoice is not paid, put a small
        semi-transparent line across the frame, such as "Review copy, not for broadcast". Keep it
        readable but not distracting, or the client will comment on the watermark. Take it off for
        the final delivery.
      </p>
      <p>
        Before you send, watch the file once yourself in a browser, on your phone if you can. It is
        the cheapest check you have.
      </p>

      <h2 id="protect-the-link">Protect the link</h2>
      <p>
        A review link is a URL. Anyone who has it can open it. Two settings make that safer, and
        most review tools offer both.
      </p>
      <ul>
        <li>
          <strong>A password.</strong> Use it for anything unreleased or under NDA. Send the
          password in a different message from the link, so one forwarded email doesn't carry both.
        </li>
        <li>
          <strong>An expiry date.</strong> Set the link to expire after the round ends. If a new
          round starts, send a new link. Old cuts stop floating around in old email threads.
        </li>
      </ul>
      <p>
        Also check whether the link allows downloads. For a draft you usually don't want the client
        to keep a copy of the file. Remember that a password and an expiry keep honest people
        honest. They are not a vault, and a client can always film their own screen.
      </p>

      <h2 id="the-message">Write the message</h2>
      <p>
        The message matters as much as the file. A client who isn't told how to leave notes will
        reply by email. A client who isn't told what you need will send a pile of opinions from five
        people. Tell them what to do and by when. Here is a short template:
      </p>
      <blockquote>
        <p>
          <strong>Subject:</strong> [Project name], cut v2 for your review
        </p>
        <p>Hi [Name],</p>
        <p>
          Here is v2 of the [project] edit: [link]. I'll send the password in a separate message.
        </p>
        <p>
          To leave a note, open the link, pause the video where you want a change, type your name,
          and write the comment. It stays pinned to that spot. You don't need an account.
        </p>
        <p>
          Please send all notes from your side in one batch by [day and date]. This is round 2 of 3.
          The link expires on [date]. If everything is fine as it is, reply "approved" and I'll
          prepare the final files.
        </p>
        <p>Thanks, [Your name]</p>
      </blockquote>
      <p>
        Two lines do most of the work. "Notes in one batch" stops the trickle of single comments
        over four days. "Round 2 of 3" reminds everyone that rounds are finite, which is far easier
        to say before a dispute than during one.
      </p>

      <h2 id="rounds-and-versions">Handle rounds and versions</h2>
      <p>
        Agree what a round is before the first cut goes out. A workable definition: one round is one
        consolidated batch of feedback from the client, and the next version is your answer to it.
        Two to three rounds is a common agreement. Put extra rounds in your quote with a price.
      </p>
      <ul>
        <li>
          <strong>One person collects the notes.</strong> If the client has a committee, ask them to
          nominate one contact. It is not your job to resolve a conflict between their marketing
          lead and their founder.
        </li>
        <li>
          <strong>Name every version.</strong> v1, v2, v3. File names like "final_FINAL_2" make it
          impossible to know what a note refers to.
        </li>
        <li>
          <strong>Keep versions together.</strong> The client should be able to see that v2 replaced
          v1, and you should be able to see which note came from which cut. Notes on an old version
          rarely apply to a new one.
        </li>
        <li>
          <strong>Close the loop.</strong> Work through the notes one by one. Mark each one done, or
          reply when you chose not to do it, and say why. Clients accept a "no" far more easily when
          it comes with a reason.
        </li>
      </ul>

      <h2 id="in-cutroom">Step by step in cutroom</h2>
      <p>
        This is how the whole thing works in cutroom. The steps for any other review tool are
        similar.
      </p>
      <ol>
        <li>
          <strong>Export the review copy.</strong> Use the settings in the table above.
        </li>
        <li>
          <strong>Create a project and upload the file.</strong> Each project has a drive for
          footage and files, and the video lives there. Uploads are processed into streaming video
          in the background, so wait until the video plays in your dashboard before you share it.
        </li>
        <li>
          <strong>Open the video and click Share.</strong> Under restricted links, choose an expiry
          (never, 1 day, 7 days or 30 days), add a password if you want one, and click Create link.
          Downloads are off for share links.
        </li>
        <li>
          <strong>Send the link</strong> with the message from the template above.
        </li>
        <li>
          <strong>The client opens the link in a browser.</strong> No account is needed. To comment,
          they pause the video and type their name. The name is required. The comment is pinned to
          that point on the timeline and shown as a numbered marker.
        </li>
        <li>
          <strong>Work through the notes.</strong> You see every note on the timeline. Reply to a
          note, and mark it resolved when it is done. If you prefer a plain list, click Export CSV
          to get the notes as a file with the columns "Timestamp,Comment", where the timestamp is
          minutes and seconds, like 1:23. Replies show up as "Reply: ...".
        </li>
        <li>
          <strong>Upload the next cut as a new version.</strong> Versions of a video are kept
          together in a stack, so round 2 sits next to round 1.
        </li>
      </ol>
      <p>
        You can try the client side first. The sample review linked at the bottom of this page opens
        the way your client would see it, with no sign-up. Plans are a flat price per team: Basic is
        ${BASIC.priceUsd} a month with {BASIC.storage}, Pro is ${PRO.priceUsd} with {PRO.storage},
        and Studio is ${STUDIO.priceUsd} with {STUDIO.storage}. Members are unlimited, there is a{" "}
        {TRIAL_DAYS}-day free trial with no card, and a full refund within 14 days of your first
        payment.
      </p>
    </GuideLayout>
  );
}
