import { Link } from "@tanstack/react-router";
import { GuideLayout, type GuideRelatedLink, type GuideTocItem } from "@/components/GuideLayout";
import type { GuideFaq } from "@/lib/guideSeo";

export const VIDEO_APPROVAL_GUIDE = {
  title: "Video approval workflow for small agencies",
  description:
    "Run video review and approval with a small agency team. Assign sign-off, cap revision rounds, name each cut, and deliver with a downloadable checklist.",
  path: "/guides/video-approval-workflow",
} as const;

export const VIDEO_APPROVAL_FAQS: ReadonlyArray<GuideFaq> = [
  {
    q: "How many revision rounds should a small agency include?",
    a: "Two is a workable starting point for a clearly scoped edit. Use the first batch for story and messaging and the second for fixes and polish. Allow more time if the client has several reviewers or if the first cut will help settle the creative direction.",
  },
  {
    q: "Who gives final approval on a client video?",
    a: "The client names someone who can authorize delivery. If brand, legal, or another team must sign off, agree who collects those decisions and who sends written approval for the exact version.",
  },
  {
    q: "Does approval carry over when I upload a new cut?",
    a: "Ask for fresh sign-off when the picture, sound, captions, or other approved content changes. A delivery encode of the same cut can go through your export checks. Agree separately which language and aspect ratio variants the client needs to see.",
  },
  {
    q: "Can clients leave video feedback in cutroom without an account?",
    a: "Yes. They open the review link in a browser, pause on the frame, enter their name, and leave a comment. Their name is required to post.",
  },
  {
    q: "How do I track final approval when using cutroom?",
    a: "Ask the named approver to confirm the version in writing. Save the decision and date with the project, and set the video's status to Done in cutroom. cutroom keeps the review versions and comments together and has no multi-stage approval chains.",
  },
];

const toc: ReadonlyArray<GuideTocItem> = [
  { id: "who-signs-off", label: "Who signs off?" },
  { id: "workflow", label: "The five stages of video approval" },
  { id: "revision-rounds", label: "Cap revision rounds and name each cut" },
  { id: "approval-message", label: "Write the approval message" },
  { id: "checklist", label: "Video approval checklist" },
  { id: "failure-modes", label: "Where approvals get stuck" },
  { id: "cutroom", label: "Where cutroom fits" },
];

const related: ReadonlyArray<GuideRelatedLink> = [
  {
    to: "/guides/send-video-to-client-for-review",
    title: "How to send a video to a client for review",
    description: "Export a review copy, protect the link, and tell the client how to leave notes.",
  },
  {
    to: "/templates/video-client-feedback-email",
    title: "Video client feedback email templates",
    description: "Get copy-ready messages for feedback, extra rounds, and final sign-off.",
  },
];

const checklist = [
  "Name the agency lead, client feedback contact, and final approver.",
  "Agree on the deliverables, included revision rounds, and feedback deadlines.",
  "Watch the exported cut and clear it internally before sharing.",
  "Send the current version with a review link, instructions, and deadline.",
  "Confirm one batch of notes, resolve conflicts, and log deferred changes.",
  "Save written approval for the exact version and any required variants.",
  "Check the delivery exports, send the files, and log the handoff.",
];

const checklistDownload = `data:text/plain;charset=utf-8,${encodeURIComponent(
  `Video approval checklist\n\n${checklist.map((item) => `[ ] ${item}`).join("\n")}\n`,
)}`;

export default function VideoApprovalWorkflowGuide() {
  return (
    <GuideLayout
      title={VIDEO_APPROVAL_GUIDE.title}
      summary="A five-stage workflow for a 2–10 person agency, from the first internal screening to delivery. Use it to collect one set of client notes per round and get written approval on a specific cut."
      toc={toc}
      faqs={VIDEO_APPROVAL_FAQS}
      related={related}
    >
      <p>
        A producer sends v2 on Monday. On Wednesday the client approves “the latest cut” in an email
        thread that started with v1. Meanwhile, the editor is working through new notes. Prevent
        that mix-up by putting the version, the decision, and the person responsible for it in each
        handoff. A shared project tracker with one row per deliverable is enough.
      </p>

      <h2 id="who-signs-off">Who signs off?</h2>
      <p>
        Assign these roles at kickoff. On a two-person agency team, the producer can double as
        creative lead. On a larger job, give each role a name and a backup for deadline week.
      </p>
      <ul>
        <li>
          <strong>Editor</strong> prepares the cuts, applies the agreed notes, flags trade-offs, and
          checks the delivery exports.
        </li>
        <li>
          <strong>Agency creative lead</strong> clears the cut for client review. The producer owns
          the schedule, sends the links, and records decisions. One person can do both jobs.
        </li>
        <li>
          <strong>Client feedback contact</strong> gathers input from reviewers and settles
          conflicting requests before confirming the batch.
        </li>
        <li>
          <strong>Client approver</strong> has authority to clear the named version for delivery.
          They can also be the feedback contact. Agree upfront who checks brand, legal, or any other
          requirements before that person signs off.
        </li>
      </ul>

      <h2 id="workflow">The five stages of video approval</h2>
      <ol>
        <li>
          <strong>Internal review.</strong> Watch the export end to end. Check it against the brief,
          including runtime, brand assets, placeholders, and any captions already in the cut. Clear
          avoidable errors before the client sees it. List the temporary elements that will still be
          visible.
        </li>
        <li>
          <strong>Client review.</strong> Send the review link and give each round a purpose. Ask
          about story and messaging on the first cut. Save detailed polish for the second round.
          Give a deadline with a time zone and ask the client contact to confirm when the batch is
          ready for the editor.
        </li>
        <li>
          <strong>Revisions.</strong> Confirm the agreed changes before editing. Bring ambiguous or
          out-of-scope notes back to the producer. Upload the next version, recap what changed, and
          point reviewers to any decisions they still need to make.
        </li>
        <li>
          <strong>Final approval.</strong> Ask the named approver for written sign-off on the exact
          cut and any variants they need to see. Record the version, approver, decision date, and
          where the confirmation lives.
        </li>
        <li>
          <strong>Delivery.</strong> Export from the approved cut. Open each file and check the
          picture, audio, captions, dimensions, and runtime against the delivery specs. Send a
          download link with a file list and any expiry date.
        </li>
      </ol>

      <h2 id="revision-rounds">Cap revision rounds and name each cut</h2>
      <p>
        Define a round in the quote as one consolidated client feedback batch and one revised cut.
        State the number included, the feedback window, and how you’ll price additional rounds.
        Agree how late feedback shifts delivery. If a request adds a new deliverable or changes the
        brief, have the producer confirm the cost and schedule in writing before the editor starts.
        Use the <Link to="/tools/video-revision-rounds">revision rounds clause tool</Link> to draft
        the terms.
      </p>
      <p>
        Keep version numbers separate from billed rounds. For example,{" "}
        <code>Acme_Launch_60s_16x9_v03</code> can be the cut submitted for final approval after two
        client rounds. Increment the version whenever the cut changes, even for an internal
        correction. Use the same version name on the file, the review page, and the approval request
        so a reply can be traced back to the right export.
      </p>

      <h2 id="approval-message">Write the approval message</h2>
      <p>
        Include the version, review link, deliverables covered, changes since the last review, and
        deadline. Give the approver a reply they can copy and tell them where to put any remaining
        blockers.
      </p>
      <blockquote>
        <p>
          <strong>Acme launch film v03 for final approval</strong>
        </p>
        <p>
          Hi Maya, please review Acme_Launch_60s_16x9_v03 at [review link]. We’ve updated the end
          card and corrected the captions from round two. This request covers the 60-second
          widescreen film. The vertical cut will come separately.
        </p>
        <p>
          By 3 p.m. ET on [date], please reply “I approve Acme_Launch_60s_16x9_v03 for delivery.” If
          anything blocks approval, please leave a note on the relevant frame and let me know when
          your notes are complete. Once approved, we’ll send the master and caption file.
        </p>
      </blockquote>

      <h2 id="checklist">Video approval checklist</h2>
      <p>
        <a href={checklistDownload} download="video-approval-checklist.txt">
          Download the checklist as plain text
        </a>
      </p>
      <ul>
        {checklist.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>

      <h2 id="failure-modes">Where approvals get stuck</h2>
      <ul>
        <li>
          <strong>Reviewers disagree.</strong> Flag the specific conflict to the client contact. Ask
          for one decision before changing that section of the edit.
        </li>
        <li>
          <strong>Notes land on an old cut.</strong> Put the current version in the subject line and
          confirm which earlier notes still apply. Timecodes can shift after a recut.
        </li>
        <li>
          <strong>The approver goes quiet.</strong> Keep the project awaiting approval. Send a
          reminder that names the version and gives the revised delivery date if sign-off slips.
        </li>
        <li>
          <strong>A change arrives after approval.</strong> Confirm the revised scope and timing,
          issue a new version, and ask for approval of that version before delivery.
        </li>
      </ul>

      <h2 id="cutroom">Where cutroom fits</h2>
      <p>
        Keep cuts together in a version stack and send a browser review link. Clients can leave
        frame-accurate comments without an account. They enter their name when they comment, and the
        editor can reply and resolve notes as the work is done.
      </p>
      <p>
        Each video has a simple status (Review, Rework or Done), so the team can see at a glance
        which cuts are waiting on the client. Keep the written sign-off itself with the project, for
        example “v03 approved by Maya on [date].” cutroom has no multi-stage approval chains or
        editing-app panels, so the producer coordinates sign-offs and the editor exports each cut
        from their editing app for upload.
      </p>
    </GuideLayout>
  );
}
