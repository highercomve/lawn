# Client review: approve cuts, draw, compare, play the storyboard

What a client can do with a cut or a script, and what the team sees of it.

## 1. Approve a cut by email

Same flow as scripts, on top of existing share links, which already do playback, notes, expiry and revoking.

- `shareLinks.reviewer?: {email, name?}` marks a personal link. `shareLinks.list` leaves those out: members must
  not see a link that answers for the client. `update` and `remove` refuse them.
- `videoReviews`: videoId, shareLinkId?, email, name?, message?, sender id/name/email, sentAt, deliveryState, deliveryAt,
  cancelledAt?, outcome?, note?, decidedAt?. Index by video. The link names its review.
- `videoReviews.send({videoId, reviewers, message})`: member, active subscription, email configured, ready, newest version,
  1 to 5 people, team rate limit shared with scripts. One live request per person and version: asking the same person again is
  refused ("already asked; send the email again instead"). Creates the link (60 days) and queues the email. It does not change the
  video's visibility.
- Email and delivery attempts work as in `scriptSending.ts` (`queuedAt` attempt, timeout, resend). The link token
  is read from the share link by the sending action, as tokens there are stored today.
- "Newest" means the newest ready version: a cut that is uploading or failed doesn't close the one before it.
  Both `send` and `decide` use it, and the page says when a newer cut exists.
- `videoReviews.forGrant({grantToken})` and `decide({grantToken, outcome, note?})`: resolve grant, link and
  review. Final; changes need a note or a comment by this person. Comments from a personal link carry
  `reviewId`, so a new 24 h grant is still the same person, and use the reviewer's name.
- The team's status follows one rule over the version's reviews, applied after send, decide and cancel: any change request
  is Rework, else anyone pending is Review, else at least one approval is Done; with none left it stays as it is. A member can still change it.
- Resending extends a live link to 60 days from then. One that ran out is replaced by a new one and stays dead. An ended personal link offers "Email me a new link", sent only to the
  stored address and rate limited, like scripts.
- `cancel({reviewId})` deletes the link and its grants, so access ends. A decision already made stays and still counts; an
  undecided request is cancelled. Deleting a video removes its reviews before its links, in the same budget.
- `/share/` gets the log, cache, referrer and framing settings of `/review/` in nginx. Personal links hide the sign-in link
  (it would copy the token into another address) and the name field.
- Dashboard: a "Client approval" block at the top of the discussion, with who was asked and what they said.
  Share page: the decision bar and dialog from script reviews, shown only for personal links.

## 2. Draw on the picture

- `drawings`: {commentId? | scriptNoteId?, videoId? | scriptId?, strokes}. Notes only carry `drawingId`, so reading a
  thread stays light; a drawing loads when its note is chosen or shown, through the same access as the note. Strokes: up to 40 of
  {tool: pen|arrow|box, color: one of 4, points: numbers 0..1 relative to the picture, 3 decimals}, simplified while drawing;
  at most 2,000 numbers in all, 500 drawings per video or script, of which reviewers can fill 400; checked on the server. Deleted with their note, video or
  script. Shown as SVG, never as HTML.
- Video: the composer (dashboard and share page) has Draw; it pauses the video and puts a drawing layer exactly over
  the picture, not the black bars. The note keeps the time at which drawing started. While
  drawing, the big play button is hidden and player shortcuts are off. Choosing a note with a drawing goes to its frame without playing (also on the share page) and shows it
  until playback moves on. Public watch notes don't draw yet, but show drawings.
- Storyboard: the note composer shows the scene's picture to draw on. The note shows the picture with the drawing. It is the
  picture of the version noted.
- Pointer events, so mouse, pen and touch work; keyboard users can still write notes. Undo, clear.

## 3. Compare two versions

A full-screen view from the version menu: two versions side by side, or one over the other with a divider. One
play button, timeline, frame steps and speed for both; sound from the one chosen. The follower is kept in step by
changing its speed slightly (over 40 ms) and only jumps when it is far off (over 400 ms). Both wait while either is loading. Different lengths: the shorter one holds its last frame. Team only.

## 4. Storyboard: length, play, print

- Scenes get `seconds?` (1 to 120); without it the current estimate is used. It counts as a change between versions.
- Play shows the pictures one after another for their time, with what we hear as subtitles; play, pause, step, close, keys.
  Team and client. Scenes with no picture show their text.
- "Print or save as PDF": a print layout (two columns with pictures, text and times, about 6 scenes per page), through the browser, so every
  language and font works. "Download CSV" for the script. No new dependencies.

Not yet: exporting the storyboard as a video file, music on it, comparing for clients, drawing by public viewers.

## Verification

Convex tests: roles, one request per person, foreign/expired grants, answer after a newer version, cancel, status rules,
person identity over two grants, no token or address leak, deletion, drawing limits. Unit tests: drawing geometry,
fitted picture box, sync correction, storyboard timeline, CSV. All checks, build, existing player tests. Browser run on a production build:
desktop and 390 px with touch. Independent code review.

An email can't be called back: removing someone in the moment between the last check and the hand-off to the provider,
or after it, leaves them an email whose link says it no longer works. Accepted.

## For the release notes

`/share/` pages can no longer be shown inside other sites (`frame-ancestors 'none'`), because a page that can approve must
not be framed. Anyone who embedded a share link will notice.
