import assert from "node:assert/strict";
import test from "node:test";
import { DraftSaver, type SaveResult, type SaveState } from "./draftSaver";

/** A server that answers when told to. */
function setup() {
  const calls: { text: string; base: number; answer: (result: SaveResult | Error) => void }[] = [];
  const states: SaveState[] = [];
  let shown = "start";
  const saver = new DraftSaver("start", 1, {
    save: (text, base) =>
      new Promise((resolve, reject) => {
        calls.push({
          text,
          base,
          answer: (result) => (result instanceof Error ? reject(result) : resolve(result)),
        });
      }),
    explain: (error) => ({ message: String(error), retry: !String(error).includes("refused") }),
    onChange: (draft, state) => {
      shown = draft;
      states.push(state);
    },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { saver, calls, settle, last: () => states.at(-1), shown: () => shown };
}

test("text typed during a save is saved next, on the new revision", async () => {
  const { saver, calls, settle, last } = setup();
  saver.edit(() => "one");
  const done = saver.flush();
  saver.edit(() => "two");
  assert.equal(calls.length, 1);
  calls[0].answer({ ok: true, revision: 2 });
  await settle();
  assert.deepEqual([calls[1].text, calls[1].base], ["two", 2]);
  calls[1].answer({ ok: true, revision: 3 });
  assert.equal(await done, true);
  assert.deepEqual([saver.unsaved, saver.savedRevision, last()], [false, 3, { kind: "saved" }]);
});

test("a conflict keeps the text until the person chooses", async () => {
  const { saver, calls, last, shown } = setup();
  saver.edit(() => "mine");
  const done = saver.flush();
  calls[0].answer({ ok: false, updatedByName: "Mia" });
  assert.equal(await done, false);
  assert.deepEqual(last(), { kind: "conflict", by: "Mia" });
  saver.offer("theirs", 5);
  saver.edit((text) => text + "!");
  assert.equal(await saver.flush(), false);
  assert.deepEqual([shown(), calls.length], ["mine!", 1]);

  const kept = saver.keep(5);
  assert.deepEqual([calls[1].text, calls[1].base], ["mine!", 5]);
  calls[1].answer({ ok: true, revision: 6 });
  assert.equal(await kept, true);
});

test("loading theirs ends the conflict, and writing goes on from it", async () => {
  const { saver, calls, shown } = setup();
  saver.edit(() => "mine");
  const done = saver.flush();
  calls[0].answer({ ok: false, updatedByName: "Mia" });
  await done;
  saver.replace("theirs", 5);
  assert.deepEqual([shown(), saver.unsaved], ["theirs", false]);
  saver.edit((text) => text + " and mine");
  void saver.flush();
  assert.deepEqual([calls[1].text, calls[1].base], ["theirs and mine", 5]);
  calls[1].answer({ ok: true, revision: 6 });
});

test("abandoned text isn't sent, also when a save was already on its way", async () => {
  const { saver, calls, settle } = setup();
  saver.edit(() => "sent");
  const done = saver.flush();
  saver.edit(() => "sent, and more");
  saver.abandon();
  assert.equal(saver.unsaved, false);
  saver.stop();
  calls[0].answer({ ok: true, revision: 2 });
  assert.equal(await done, true);
  await settle();
  assert.deepEqual([calls.length, saver.unsaved], [1, false]);
});

test("someone else's save shows up only when nothing here is waiting", () => {
  const { saver, shown } = setup();
  saver.offer("newer", 2);
  assert.equal(shown(), "newer");
  saver.offer("older", 1);
  assert.equal(shown(), "newer");
  saver.edit(() => "typing");
  saver.offer("newest", 3);
  assert.equal(shown(), "typing");
  saver.resume();
});

test("a lost connection is retried, a refusal isn't, and nothing runs after the page is gone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { saver, calls, last } = setup();
  const fail = async (message: string) => {
    const done = saver.flush();
    calls.at(-1)!.answer(new Error(message));
    assert.equal(await done, false);
    assert.equal(last()?.kind, "failed");
  };
  saver.edit(() => "text");
  await fail("offline");
  t.mock.timers.tick(5_000);
  assert.equal(calls.length, 2);
  await fail("refused");
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 2);
  saver.stop();
  await fail("offline");
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 3);
  assert.equal(saver.unsaved, true);
});
