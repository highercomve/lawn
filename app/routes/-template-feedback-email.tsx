import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CopyButton } from "@/components/CopyButton";
import { MarketingLayout } from "@/components/MarketingLayout";
import { ToolCta } from "@/components/ToolCta";
import {
  EMPTY_FIELDS,
  FEEDBACK_TEMPLATES,
  emailText,
  fillTemplate,
  splitPlaceholders,
  type FeedbackTemplate,
  type TemplateFields,
} from "@/lib/feedbackTemplates";

export const FEEDBACK_EMAIL_FAQS: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "What should a client feedback email for a video include?",
    a: "A link to the exact version, a short note on what you want feedback on, a date for replies and a clear way to send notes. Asking for one combined list, with a timecode or a comment on the exact moment for each note, saves you from untangling several threads later.",
  },
  {
    q: 'How do I get specific feedback instead of notes like "make it pop"?',
    a: "Ask three small questions: which moment is it about, what feels off right now (pace, colour, sound, graphics), and whether there is an example with the feel they mean. The vague feedback template above does exactly that, and it keeps the tone friendly.",
  },
  {
    q: "How do I chase a client who has not sent feedback?",
    a: "Start with a short, polite nudge that restates the deadline and makes replying easy, such as asking for just the biggest points. If that goes unanswered, send a firmer follow-up that says what happens next, for example that the project moves to your next free slot. Both versions are above.",
  },
  {
    q: "Do these templates work with any review link?",
    a: "Yes. They are written to work with any link, whether you share a video through a review tool, a cloud folder or a private page. Paste your link into the form and every template updates. The only thing that changes between tools is how easily your client can leave notes on the exact moment.",
  },
];

const inputClass =
  "w-full border-2 border-[var(--border)] bg-[var(--background)] px-4 py-3 text-base font-bold text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";
const labelClass = "mb-2 block text-xs font-black tracking-wider uppercase";

type FieldDefinition = {
  key: keyof TemplateFields;
  label: string;
  placeholder: string;
  type?: "text" | "url";
};

const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { key: "yourName", label: "Your name", placeholder: "Sam" },
  { key: "clientName", label: "Client name", placeholder: "Dana" },
  { key: "projectName", label: "Project name", placeholder: "Spring launch film" },
  { key: "reviewLink", label: "Review link", placeholder: "https://...", type: "url" },
  { key: "deadline", label: "Deadline", placeholder: "Friday 12 December" },
];

function FieldsForm({
  fields,
  onChange,
}: {
  fields: TemplateFields;
  onChange: (next: TemplateFields) => void;
}) {
  const baseId = useId();

  return (
    <form
      className="border-2 border-[var(--border)] bg-[var(--surface-alt)] p-6 md:p-8"
      onSubmit={(event) => event.preventDefault()}
    >
      <h2 className="mb-2 text-2xl font-black tracking-tighter uppercase">Fill in your details</h2>
      <p className="mb-6 text-sm text-[var(--foreground-muted)]">
        Every email below updates as you type. Anything you leave empty stays as a [placeholder] for
        you to fill in. Nothing is stored or sent anywhere.
      </p>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {FIELD_DEFINITIONS.map((field) => (
          <div key={field.key} className="min-w-0">
            <label htmlFor={`${baseId}-${field.key}`} className={labelClass}>
              {field.label}
            </label>
            <input
              id={`${baseId}-${field.key}`}
              type={field.type ?? "text"}
              value={fields[field.key]}
              placeholder={field.placeholder}
              autoComplete="off"
              onChange={(event) => onChange({ ...fields, [field.key]: event.target.value })}
              className={inputClass}
            />
          </div>
        ))}
      </div>
    </form>
  );
}

function Highlighted({ text }: { text: string }) {
  return (
    <>
      {splitPlaceholders(text).map((part, index) =>
        part.placeholder ? (
          <span key={index} className="bg-[var(--surface-muted)] font-bold">
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

function TemplateCard({
  template,
  index,
  fields,
}: {
  template: FeedbackTemplate;
  index: number;
  fields: TemplateFields;
}) {
  const subject = fillTemplate(template.subject, fields);
  const body = fillTemplate(template.body, fields);

  return (
    <article
      id={template.id}
      className="scroll-mt-24 border-2 border-[var(--border)] bg-[var(--background)]"
    >
      <header className="border-b-2 border-[var(--border)] bg-[var(--surface-strong)] p-5 text-[var(--foreground-inverse)] md:p-6">
        <p className="text-xs font-black tracking-wider text-[var(--accent-light)] uppercase">
          Template {index + 1}
        </p>
        <h3 className="mt-1 text-xl leading-tight font-black tracking-tight md:text-2xl">
          {template.title}
        </h3>
      </header>
      <div className="p-5 md:p-6">
        <p className="mb-5 border-l-4 border-[var(--accent)] pl-4 text-sm font-medium">
          <span className="font-black">When to use it: </span>
          {template.tip}
        </p>

        <p className="mb-2 text-xs font-black tracking-wider uppercase">Subject</p>
        <p className="mb-5 border-2 border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3 text-sm font-bold [overflow-wrap:anywhere]">
          <Highlighted text={subject} />
        </p>

        <p className="mb-2 text-xs font-black tracking-wider uppercase">Email</p>
        <p className="border-2 border-[var(--border-subtle)] bg-[var(--surface)] p-4 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
          <Highlighted text={body} />
        </p>

        <div className="mt-5 flex flex-wrap gap-3">
          <CopyButton text={emailText(template, fields)} label="Copy email" />
          <CopyButton text={subject} label="Copy subject" variant="outline" />
        </div>
      </div>
    </article>
  );
}

export default function FeedbackEmailTemplates() {
  const [fields, setFields] = useState<TemplateFields>(EMPTY_FIELDS);

  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 pt-16 pb-12 md:pt-24 md:pb-16">
        <div className="mx-auto max-w-5xl">
          <h1 className="text-4xl leading-[0.9] font-black tracking-tighter uppercase sm:text-6xl md:text-8xl">
            Client feedback
            <br />
            email templates.
          </h1>
          <p className="mt-8 max-w-2xl text-xl font-bold md:text-2xl">
            {FEEDBACK_TEMPLATES.length} copy-paste emails for video editors: send a cut, chase late
            notes, ask for specific feedback, handle extra rounds and get final approval.
          </p>
          <p className="mt-4 max-w-2xl text-sm text-[var(--foreground-muted)]">
            Free to use, and they work with any review link. Fill in your details and copy.
          </p>
        </div>
      </section>

      {/* Form and index */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-12 md:py-16">
        <div className="mx-auto max-w-5xl">
          <FieldsForm fields={fields} onChange={setFields} />
          <nav aria-label="Templates" className="mt-8">
            <p className="mb-3 text-xs font-black tracking-wider uppercase">Jump to a template</p>
            <ol className="grid gap-x-8 gap-y-1 text-sm font-bold sm:grid-cols-2">
              {FEEDBACK_TEMPLATES.map((template, index) => (
                <li key={template.id}>
                  <a
                    href={`#${template.id}`}
                    className="inline-block py-1.5 underline underline-offset-4 hover:text-[var(--accent)]"
                  >
                    {index + 1}. {template.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </div>
      </section>

      {/* Templates */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-12 md:py-16">
        <div className="mx-auto grid max-w-5xl gap-8">
          {FEEDBACK_TEMPLATES.map((template, index) => (
            <TemplateCard key={template.id} template={template} index={index} fields={fields} />
          ))}
        </div>
      </section>

      {/* Tips */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-16 md:py-24">
        <div className="mx-auto max-w-5xl">
          <h2 className="mb-6 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
            Why these emails work.
          </h2>
          <ul className="max-w-3xl space-y-4 font-medium">
            <li>
              <span className="font-black">One link, one version. </span>Name the version in every
              email, so nobody reviews an old cut.
            </li>
            <li>
              <span className="font-black">One combined list. </span>Asking for everyone's notes
              together stops five people from sending five conflicting threads.
            </li>
            <li>
              <span className="font-black">A date, with a reason. </span>A deadline plus what
              happens after it gets answered more often than "when you can".
            </li>
            <li>
              <span className="font-black">Notes tied to a moment. </span>"Make the second shot
              brighter" beats "it feels dark". A timecode or a comment on the exact frame removes
              the guessing.
            </li>
          </ul>
          <p className="mt-8 max-w-3xl text-sm text-[var(--foreground-muted)]">
            Setting expectations before the first cut helps even more. The{" "}
            <Link
              to="/tools/video-revision-rounds"
              className="font-bold underline underline-offset-4"
            >
              revision rounds clause generator
            </Link>{" "}
            writes the contract clause and kickoff email for you.
          </p>
        </div>
      </section>

      {/* A short note on cutroom */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--surface-alt)] px-6 py-10">
        <div className="mx-auto max-w-5xl">
          <p className="max-w-3xl border-l-4 border-[var(--accent)] pl-4 text-sm font-medium">
            A note on the review link: any link works with these emails. If you want your client to
            comment on the exact point of the video without making an account, cutroom is built for
            that.
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section className="border-b-2 border-[var(--border)] bg-[var(--background)] px-6 py-16 md:py-24">
        <div className="mx-auto max-w-4xl">
          <h2 className="mb-10 text-3xl leading-none font-black tracking-tighter uppercase md:text-5xl">
            FAQ.
          </h2>
          <div className="divide-y-2 divide-[var(--border)] border-y-2 border-[var(--border)]">
            {FEEDBACK_EMAIL_FAQS.map((faq) => (
              <div key={faq.q} className="py-6">
                <h3 className="text-lg font-black tracking-tight md:text-xl">{faq.q}</h3>
                <p className="mt-2 font-medium text-[var(--foreground-muted)]">{faq.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <ToolCta current="/templates/video-client-feedback-email" />
    </MarketingLayout>
  );
}
