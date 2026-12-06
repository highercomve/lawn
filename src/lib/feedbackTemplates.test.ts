import assert from "node:assert/strict";
import test from "node:test";

import {
  EMPTY_FIELDS,
  FEEDBACK_TEMPLATES,
  emailText,
  fillTemplate,
  splitPlaceholders,
} from "./feedbackTemplates";

const FILLED = {
  yourName: "Sam",
  clientName: "Dana",
  projectName: "Spring Launch",
  reviewLink: "https://example.com/r/abc",
  deadline: "Friday 12 December",
};

test("there are 6 to 8 templates, each with a subject, body and tip", () => {
  assert.ok(FEEDBACK_TEMPLATES.length >= 6 && FEEDBACK_TEMPLATES.length <= 8);
  for (const template of FEEDBACK_TEMPLATES) {
    assert.ok(template.subject && template.body && template.tip, template.id);
  }
  assert.equal(
    new Set(FEEDBACK_TEMPLATES.map((template) => template.id)).size,
    FEEDBACK_TEMPLATES.length,
  );
});

test("empty fields leave placeholders in place", () => {
  const first = FEEDBACK_TEMPLATES[0];
  assert.equal(fillTemplate(first.body, EMPTY_FIELDS), first.body);
  assert.match(first.body, /\[client name\]/);
});

test("filled fields replace every occurrence", () => {
  for (const template of FEEDBACK_TEMPLATES) {
    const text = emailText(template, FILLED);
    for (const placeholder of [
      "[client name]",
      "[your name]",
      "[project name]",
      "[review link]",
      "[deadline]",
    ]) {
      assert.equal(text.includes(placeholder), false, `${template.id} ${placeholder}`);
    }
  }
  assert.match(emailText(FEEDBACK_TEMPLATES[0], FILLED), /^Subject: Spring Launch: first cut/);
});

test("whitespace-only fields count as empty", () => {
  assert.equal(
    fillTemplate("Hi [client name],", { ...EMPTY_FIELDS, clientName: "   " }),
    "Hi [client name],",
  );
});

test("templates are neutral and free of em dashes and banned phrases", () => {
  for (const template of FEEDBACK_TEMPLATES) {
    const text = `${template.title} ${template.tip} ${template.subject} ${template.body}`;
    assert.equal(text.includes("—"), false, template.id);
    assert.equal(/cutroom|devcrowd|credit card/i.test(text), false, template.id);
  }
});

test("splitPlaceholders marks bracketed parts", () => {
  assert.deepEqual(splitPlaceholders("Hi [client name], hello"), [
    { text: "Hi ", placeholder: false },
    { text: "[client name]", placeholder: true },
    { text: ", hello", placeholder: false },
  ]);
});
