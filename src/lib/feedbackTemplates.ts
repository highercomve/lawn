// Client feedback email templates for video editors. They are neutral: they
// work with any review link. Bracketed placeholders such as [client name] are
// replaced from the form when it has a value, and left as they are otherwise.

export type TemplateFields = {
  yourName: string;
  clientName: string;
  projectName: string;
  reviewLink: string;
  deadline: string;
};

export const EMPTY_FIELDS: TemplateFields = {
  yourName: "",
  clientName: "",
  projectName: "",
  reviewLink: "",
  deadline: "",
};

const FIELD_PLACEHOLDERS: Record<keyof TemplateFields, string> = {
  yourName: "[your name]",
  clientName: "[client name]",
  projectName: "[project name]",
  reviewLink: "[review link]",
  deadline: "[deadline]",
};

export type FeedbackTemplate = {
  id: string;
  title: string;
  /** One line on when to reach for this email. */
  tip: string;
  subject: string;
  body: string;
};

export const FEEDBACK_TEMPLATES: readonly FeedbackTemplate[] = [
  {
    id: "first-cut",
    title: "Send the first cut for review",
    tip: "Use it when you send the first version, so the client knows what to look at and how to send notes.",
    subject: "[project name]: first cut for your review",
    body: `Hi [client name],

The first cut of [project name] is ready for you to watch: [review link]

This is a first pass, so please read it as a draft. [Music, colour and graphics are placeholders.] What I would most like your thoughts on is the structure, the story and whether the tone feels right.

To make the notes easy for both of us:
- Watch the whole thing once before writing anything down.
- Gather everyone's notes into one list. This cut starts round 1 of [number of rounds] revision rounds, so one combined list works best.
- Point to the moment each note is about, with a timecode or a comment on the exact frame.

If you can send your notes by [deadline], I will plan the next version around them. If anything is unclear, just reply to this email.

Thanks,
[your name]`,
  },
  {
    id: "revised-cut",
    title: "Send a revised cut and what changed",
    tip: "Use it with every new version, so the client checks the changes instead of rewatching and finding new things.",
    subject: "[project name]: version [version number] is ready",
    body: `Hi [client name],

Here is the revised cut of [project name]: [review link]

What changed since the last version:
- [change 1]
- [change 2]
- [change 3]

Notes I have not applied yet, and why: [note and short reason, or delete this line]

Everything else is the same as before, so you only need to check the points above. If something new catches your eye, please send it as one list by [deadline].

This is revision round [round number] of [number of rounds].

Thanks,
[your name]`,
  },
  {
    id: "chase-gentle",
    title: "Chase late feedback, the polite version",
    tip: "Use it a few days after the deadline passes, when you still assume the client is simply busy.",
    subject: "Quick check-in on [project name]",
    body: `Hi [client name],

Just a friendly nudge about [project name]. I sent the cut over on [date you sent it] and have not heard back yet, which is completely fine. I know things get busy.

Whenever you have a few minutes, the cut is here: [review link]

If it is easier, a short list of the biggest points is plenty to keep us moving. Could you send notes by [deadline]? If that date does not work, tell me what does and I will plan around it.

Thanks,
[your name]`,
  },
  {
    id: "chase-firm",
    title: "Chase late feedback, the firmer version",
    tip: "Use it after a polite nudge went unanswered, to put a clear date on what happens next.",
    subject: "[project name]: notes needed by [deadline]",
    body: `Hi [client name],

I am following up again on [project name]. I still need your notes on the latest cut before I can move on: [review link]

I have kept time in my schedule for the next round, but I can only hold it until [deadline]. If I do not have notes by then, I will need to move the project to my next free slot, and the delivery date will move with it.

If you are stuck, or need to bring someone else in to review, let me know and we can work out a plan together.

Thanks,
[your name]`,
  },
  {
    id: "vague-feedback",
    title: "Ask for specific notes when feedback is vague",
    tip: 'Use it when a note like "make it pop" or "it needs more energy" could be read three different ways.',
    subject: "[project name]: help me get your note right",
    body: `Hi [client name],

Thanks for the feedback on [project name]. I want to get the changes right first time, and one of your notes could mean different things to me than it does to you:

"[the vague note, for example make it pop]"

Could you help me narrow it down?
- Which moment or section is it about? A timecode or a comment on the frame is perfect.
- What feels off right now: the pace, the colour, the sound, the graphics, or something else?
- Is there a video or a frame you have seen that has the feel you mean? A link is plenty.

Once I know where to look, I will make the change and send it back for review: [review link]

Thanks,
[your name]`,
  },
  {
    id: "out-of-scope",
    title: "Say feedback is out of scope or needs an extra round",
    tip: "Use it when notes change the brief or go past the rounds you agreed, before you do any of the extra work.",
    subject: "[project name]: some of these notes are outside the current scope",
    body: `Hi [client name],

Thanks for the latest notes on [project name]. Most of them fit inside the revisions we agreed. A few are bigger than a revision, because they [change the brief, need new footage or go past the agreed rounds]:
- [out-of-scope note]

Our agreement includes [number of rounds] revision rounds, and we are now on round [round number]. Changes like these, or a round beyond what is included, are billed as extra work. For this I would estimate [price] and [extra time needed].

I would be glad to do it. If you would like me to go ahead, reply with a yes and I will schedule it in. If you would rather stay within the current scope, I will apply only the notes that are covered and we will carry on from there. Either is fine with me.

Thanks,
[your name]`,
  },
  {
    id: "final-approval",
    title: "Request final approval and sign-off",
    tip: "Use it when you think the cut is done, to get one clear written yes on a named version.",
    subject: "[project name]: ready for your final sign-off",
    body: `Hi [client name],

Version [version number] of [project name] is ready for final approval: [review link]

Before you sign off, please check:
- The spelling of names, titles and any on-screen text.
- Music, voice and audio levels.
- Logos and legal text.
- That every note from earlier rounds has been dealt with.

If everything looks right, please reply with the word "approved" by [deadline], and make sure anyone else who needs to sign off has seen this version. Once you approve, I will export the final files. After approval, further changes count as new work.

Thanks,
[your name]`,
  },
  {
    id: "deliver-final",
    title: "Deliver the final files",
    tip: "Use it once the cut is approved, to hand over files, say how long the link lasts and wrap up the project.",
    subject: "[project name]: final files",
    body: `Hi [client name],

Thank you for approving [project name]. The final files are ready: [download link]

In the folder:
- [file 1, for example the master file in full resolution]
- [file 2, for example a version for social]
- [file 3, for example captions or subtitles]

The link stays active until [link expiry date], so please download the files and keep a copy of your own. I will keep the project files for [archive period] in case you need another export. If you need a different format, just ask.

The invoice for the final payment is [invoice reference or attached]. It has been a pleasure working on this with you, and I would be glad to work together again.

Thanks,
[your name]`,
  },
];

/** Replace the form's placeholders with its values. Empty fields stay as placeholders. */
export function fillTemplate(text: string, fields: TemplateFields): string {
  let result = text;
  for (const key of Object.keys(FIELD_PLACEHOLDERS) as Array<keyof TemplateFields>) {
    const value = fields[key].trim();
    if (value) result = result.split(FIELD_PLACEHOLDERS[key]).join(value);
  }
  return result;
}

/** The text a user copies: subject line, a blank line, then the body. */
export function emailText(template: FeedbackTemplate, fields: TemplateFields): string {
  return `Subject: ${fillTemplate(template.subject, fields)}\n\n${fillTemplate(template.body, fields)}`;
}

/** Split text into plain and [bracketed] parts so placeholders can be highlighted. */
export function splitPlaceholders(text: string): Array<{ text: string; placeholder: boolean }> {
  return text
    .split(/(\[[^\]\n]+\])/)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, placeholder: /^\[[^\]\n]+\]$/.test(part) }));
}
