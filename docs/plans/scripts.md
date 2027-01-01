# Scripts: write, send, review like a PR, revise

Write a script inside a project, email it to the client, and review it like a pull request: notes on any
scene, approve or ask for changes, then a new version with what changed marked. Reviewers need no account and
type no codes. Script and storyboard are one document, approved together in each version. Cuts can be linked to
the version they follow, and say when a newer one came after.

## What people do

1. In a project: New script. A script is a list of scenes; each has what we see, what
   we hear, and an optional storyboard picture. Saves by itself. Shows scene count and estimated length.
   Two views of the same scenes: Script and Storyboard.
2. Send for review: 1 to 5 people (name optional, email), optional message. This freezes the draft
   as version N and emails each person a button. Nobody types a code or makes an account.
3. The client opens the link (desktop or phone), reads the script or storyboard, writes notes on a
   scene or on the whole script, replies, then approves or requests changes.
4. The writer sees notes live beside the scene, replies, resolves, edits, sends version N+1.
   The reviewer's same link then shows N+1 with word-level changes marked against the version
   they last decided on or, failing that, the latest earlier version they were asked about. With neither, nothing is marked.
5. A video in the project can be linked to the script. It shows which version it follows, on both pages, and
   says when a newer version came after it. Someone on the team confirms when it follows the new one.
6. All versions, notes and decisions stay readable. The writer is emailed about each decision.

## Data (additive)

Light rows for lists, scenes apart, so cards and history never read whole scripts.

- `scripts`: projectId, teamId, title, draftBodyId, draftRevision, sceneCount, updatedAt,
  updatedByName, latestVersion (0 = never sent), sentRevision. Index by project.
- `scriptBodies`: scriptId, scenes [{id, picture, sound, frameId?}]. One for the draft
  (replaced in place), one frozen per version.
- `scriptVersions`: scriptId, number, title, bodyId, message?, sender id, name and email, sentAt.
  Immutable. Index by script+number. At most 100 per script.
- `scriptReviewers`: scriptId, email (normalised), name?, removedAt?, lastOpenedAt?.
- `scriptRequests`: one row per version and reviewer: scriptId, versionNumber, reviewerId,
  deliveryState (queued/sent/failed), deliveryAt, cancelledAt?, outcome?, note?, decidedAt?.
  Decisions live here, so who was asked, what arrived and what they said stay true per version.
- `scriptReviewLinks`: reviewerId, tokenDigest (SHA-256 of 32 random bytes), expiresAt (60 days).
  A new token per email; older ones work until they expire. Removing a reviewer deletes all of
  them, and inviting again makes new ones only.
- `scriptNotes`: scriptId, versionNumber, sceneId?, parentId?, memberId? or reviewerId?,
  authorName, text, createdAt, resolvedAt?. Index by script.
- `scriptCuts`: scriptId, stackId (the cut's version stack), versionNumber. One per stack, so a new cut keeps it.
- `scriptFrames`: scriptId, storageId, size; their sum is `pictureBytes` on the script. Convex file storage. Index by script and storageId.

Status of a version comes from its requests that aren't cancelled: changes requested if any asked for
changes; approved if there is at least one and all approved; otherwise in review. With none left
it is "No reviewers", never approved. Removing a reviewer cancels only an undecided request;
decisions already made still count. "Edited since vN" when draftRevision differs from sentRevision.

Limits checked on the server: 100 scenes, 2,000 characters per field, 200 KB per script, 5 reviewers per
send, 200 scripts per project, 2,000 characters per note, 200 pictures per script, 1,000 notes per script
of which reviewers can fill 800, so the writer can always answer.

## Access

- Members use `requireProjectAccess`: viewer reads, member writes. Sending needs an active
  subscription, like other publishing. Scene ids are client-made, validated by shape and uniqueness.
- Reviewers use public functions that take the link token. A single helper hashes it and checks
  link expiry, reviewer not removed, and script/project/team existence. It returns only that
  script's sent versions: never the draft, other reviewers' addresses, or other project data.
- The link is the proof of identity: it goes only to the invited inbox, and members are
  never shown it. Whoever holds a forwarded link can act as that reviewer, like a share link. The page
  says "Reviewing as <email>". This is the trade for having no codes.
- Opening a link changes nothing that matters, so mail scanners can't approve. Only explicit mutations decide.
  Deciding is allowed on the latest sent version only, and the client sends the number it was looking at.
- Expired link: the page offers "Email me a new link", sent only to that link's own address.
- A reviewer sees and comments on only the versions they were asked about, and decides only if they
  were asked about the latest. If a newer one went out without them, the page says so.
- Every function starts from the script row and authorises through its own stored project. Notes, parents,
  scenes and pictures are checked to belong to that script and version.
- Other reviewers see "Reviewer" or "Team member" when someone has no name, never an address.
- Rate limits (existing component): sends per team/hour, notes per reviewer/minute, renewals per reviewer/hour.
  Raw tokens are made inside the sending action and never stored or scheduled.
- Frames: JPEG/PNG/WebP, resized in the browser to 1600 px, at most 3 MB. They go through an action that checks
  the person, what the file is and the team's storage before keeping anything. Counted in the team's storage (`assertTeamCanStoreBytes`, the storage
  trigger and recount). Served by Convex's unguessable URLs, which outlive a removed reviewer for
  someone who saved one; accepted, as that person already saw the picture. A frame is deleted only with its script, so
  approved versions never lose pictures. A picture taken off a scene, or added to one that was
  deleted meanwhile, also stays and counts until then: versions and Undo may still need it, and there are at most
  200 small ones per script. A daily job deletes stored files over a day old
  that no frame row owns.

## Saving

The editor keeps local text and saves 800 ms after typing stops, one save in flight, with the
`draftRevision` it is based on. On a conflict the server refuses; the page keeps the person's text and offers
"Keep mine" or "Load theirs". Unsaved text warns on leaving. Sending first waits for the save and passes the
revision, so what is frozen is what was on screen.

## Sending and email

- One mutation checks role, subscription, `emailConfigured()`, `draftRevision` and `expectedLatestVersion`, freezes
  the version, adds the requests and queues one action per request. A second click or tab is refused, not doubled.
- Deleting a project drains its scripts one after another, as it does videos. A link into one not reached yet works
  for those few seconds; accepted.
- Each action makes its token, sends with a 10 s timeout and records sent or failed; a thrown error is failed. It rechecks that
  script, request and reviewer are all still active in the same mutation that stores the token digest, and sends only if that succeeds. A request queued for over 2 minutes shows as failed. "Resend" on a person mints a
  new token for the same version. A duplicate email is harmless.
- Client emails have their own template (who, which script, message, one button) and reply to the sender.
  Decision emails go to the sender if still a member with an address; failure is logged and the decision
  already shows in the app.
- Writers can delete a script (admin, or its team's owner) after confirming, and remove a reviewer.
- If version N+1 arrives while a reviewer is typing, their text stays and a bar offers the new version.

## Code

Backend: `convex/scripts.ts` (drafts), `scriptSending.ts` (versions, reviewers, emails),
`scriptReview.ts` (reviewer functions), `scriptNotes.ts`, `scriptCuts.ts`, `scriptDeletion.ts`, `scriptModel.ts` (validators, limits,
status, link check), `scriptEmails.ts`. Deletion joins the project subtree batch and runs before the leaf is removed, few bodies at a time
(bytes, not only documents, bound a batch); single-script deletion uses the same batch.
Frontend: routes `dashboard/$teamSlug/$projectId/scripts/$scriptId` and `/review/$token`; components in
`src/components/scripts/`; `src/lib/scriptScenes.ts` (lengths and changes) and `src/lib/draftSaver.ts` (saving), both free of React.
Scripts appear as cards at the top of the project page; with none, one quiet "New script" button.
`/review/$token` mounts Convex without Clerk. nginx gives it its own location with
`try_files /_shell.html =404` (a fallback redirect would lose the headers), `access_log off`, `no-store`,
`Referrer-Policy: no-referrer` and `frame-ancestors 'none'`. Any proxy in front must not log these addresses either. Resend click tracking must stay off. First-touch records it as `/review`, not the token.

## Out of scope

Importing PDF/Final Draft files, live co-editing, formal approval of cuts by the client (the existing review link
covers notes on cuts), linking a cut timecode to a scene.

## Verification

Convex tests: role checks; draft conflict; freezing; token expiry, removal, foreign script; no draft or address
leak; decision on an old version refused; double decision; double send; reviewer left out of N+1; removal and re-invitation;
maximum-size scripts in lists and deletion; storage accounting; status with several reviewers; cascade
deletion including stored files; rate limits; failed email. Unit tests for the diff. All existing
checks and the production build. nginx headers from the built image. Recorded
end-to-end run on a local deployment at 1440 px and 390 px, light and dark: write, pictures, send, email, notes,
request changes, reply, edit, v2 with changes, approve, expired and removed links.
