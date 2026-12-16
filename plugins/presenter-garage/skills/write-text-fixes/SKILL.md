---
name: write-text-fixes
description: Write a list of slide text corrections into a ProPresenter workspace through Presenter Garage, so that the person ticks each one and the result is checked. Use when changes to lyrics or other slide words are agreed and should be written, whether they come from a proofread, a comparison or the person's own list.
---

# Write text fixes into a workspace

Every change is planned, shown to the person and ticked by them before
anything is written. Presenter Garage keeps its own guards (a backup of every
file it changes, the person's choice, a read-back). The steps below add what
those guards cannot: the right workspace, the right lines, a quiet
ProPresenter, and a second copy the person can find.

## 1. Check the workspace

Call `read_workspace`. Its `name`, `path` and, for ProPresenter 22, whether it
syncs with ProPresenter Cloud must be the workspace the person means, and
`editing` must be true. If not, `find_workspaces` then `switch_workspace` (the
person approves it).

Done when the person has confirmed the name.

## 2. Find every line

For each fix, find the line's address with `list_presentations` and `text`
(a phrase from the line, case and accents ignored), or `read_presentation` for
a whole song. Record path, `boxIndex` and `lineIndex` as they read now:
`boxIndex` counts boxes across the whole presentation, not per slide.

- Apply each fix as a rule to every line of the song, not only to the line
  you were given: the same mistake usually repeats in other verses, the
  chorus or the title slide. Ask the person about the extra lines you find.
- A line already reading the fixed text is skipped, and said.
- Say which slide each line is on as ProPresenter numbers them, from 1.
- Look for characters that do not show: a soft hyphen (U+00AD), a
  non-breaking space, two spaces. Check with the JSON, not by eye.

Done when every fix has an address or is marked already fixed, and every
question about wording has the person's answer.

## 3. Plan a review page

Call `plan_edits` with `review` set to an absolute folder outside the
workspace, such as one in the project the person works in. A new review folder
is made inside it: the answer's `review`. Every line is one tick box, so a line
with two fixes gets them together, in one edit.

- One review holds up to 2000 changes. For a big plan, make several reviews,
  each with its own songs. A song must never be in two reviews that are
  waiting to be written: a write skips any presentation changed since its
  review was planned. Plan the next review for those songs after the first
  one is written.
- Give the person the page's URL. Every change starts ticked: ask them to
  untick what they do not want and tell you when they are done. The ticks
  and notes are theirs alone: the review folder's files are not yours to
  change.

Done when the person says they have chosen.

## 4. Read their choices and notes

Call `read_review`. A note asking for more ("also remove the double spaces in
this song") becomes a new review for that song, planned once this one is
written, or now if the person unticks that song's changes here.

## 5. Ask, then make the workspace quiet

Ask the person afresh before writing. Say how many lines, in how many songs,
where the backups will be, and how to undo the write.

Then have the person:

- for a ProPresenter Cloud workspace, first ask that nobody edits these songs
  anywhere until the change has synced: pausing sync here does not stop
  another computer, and at the next sync one computer's whole text box can
  replace the other's without a word. Then let every other computer that
  edits these songs finish syncing, so none has a change to them still
  waiting, and only then let Cloud sync finish here and pause it. While it
  is paused, change nothing else in this workspace on this computer: resuming
  sends every change made here meanwhile, in any song, and one to a box
  another computer also changed can lose to it or replace it;
- quit ProPresenter. A ProPresenter 22 workspace cannot be written while it is
  open, and a running ProPresenter 7 can save its own copy of a song over the
  change.

## 6. Make a second backup

Presenter Garage backs up the files it changes, into its own data folder.
Also copy what the person would need to put things back into a dated folder
they can find, such as `~/Documents/presenter-garage-backups/<task>/<UTC time>/`,
with a `SHA256SUMS` file:

- ProPresenter 22: from the workspace's `DocumentStore` folder,
  `workspace-v1.sqlite3`, its `-wal` and `-shm` files if they exist, and
  `media-projection-cache-v1.json`.
  Check the copy with `sqlite3 "file:<copy>?immutable=1" "pragma quick_check"`.
  That reads the main file only. If a `-wal` was copied, also copy the backed-up
  files to a scratch folder and run `pragma quick_check` there with a plain
  `sqlite3 <scratch copy>`, which reads the WAL and may fold it in. Leave the
  backup itself untouched, so its checksums still match.
- ProPresenter 7: the `.pro` files about to change.

Done when the checksums of the copies match.

## 7. Write and read back

Call `apply_edits` with the answer's `review` folder. The person confirms the
chosen set when their app asks. Presenter Garage reads each file back itself.
Tell the person what its answer says was written and what was skipped: a
presentation changed since the plan is skipped, and needs a new plan.

Done when every ticked change is written or its skip is explained.

## 8. Check in ProPresenter

Ask the person to open ProPresenter and look at a few of the songs. For a
Cloud workspace: check on this computer first, then resume Cloud sync, then
check a song on another computer that syncs it.

To undo:

Before any undo that writes, quit ProPresenter, which was opened again for
this check. In a Cloud workspace whose sync is still paused from step 5,
keep it paused: syncing first would send out the change being undone. Once
sync has resumed, repeat step 5 in full instead, in its order.

Putting backed-up files back also throws away everything changed in them
since the backup, in any song of the database. Before restoring, ask the
person whether anything was changed since the backup; if so, or if they are
unsure, reverse only this task's lines with `plan_edits` instead, as below.

While a Cloud workspace's sync is still paused, `plan_edits` refuses the
songs this task wrote, since they have not synced. The person then chooses:
restore the backup with sync still paused, which loses whatever else was
changed since the backup on this computer; or resume sync and reverse only
this task's lines afterwards, which sends this task's change to every other
computer first, until the reversal is written and synced. Resuming also
sends anything else changed on this computer while sync was paused: before
resuming, let every other computer that edits these songs finish syncing,
and ask whether anything was changed here, and whether any of those songs,
or of this task's, was also changed on another computer meanwhile. If one was, the
next sync keeps one side's whole box, not necessarily the one the person
would keep: have them note down both versions and choose before resuming,
and after the sync put back with a reviewed `plan_edits` any box that lost.
Either way, ask that nobody edits those songs elsewhere until they have
synced.

- ProPresenter 7: put the backed-up `.pro` files back while ProPresenter is
  closed;
- ProPresenter 22 without Cloud, or before Cloud sync resumes: with
  ProPresenter and everything else that opens the database closed, delete the
  workspace's `-wal` and `-shm` files, then copy the second backup's files
  back. A `-wal` left beside the restored database would bring the write back;
- ProPresenter 22 after Cloud sync resumes: for each song, find the revision
  before this task's write with `read_presentation` and `revisions`, plan the
  revert to it with `plan_revert` and `review`, and give the person the page.
  A revert also undoes whatever was changed after the write, on any computer,
  so ask them to untick every change this task did not make. A line changed
  both by this task and later is one change there, so ask them to untick it
  too. Then call `apply_edits` with the review folder, as in step 7. Copying
  the database back then would fight with the copies the other computers
  already have.
- Where `plan_revert` refuses (a slide removed since, say), or for a line
  unticked because it was changed again later: if a revert has just written
  that song, first have the person open ProPresenter, let Cloud sync finish,
  then pause it and quit again, since a song not yet synced is refused. Plan the reverse of only this
  task's words with `plan_edits` and `review`, from the line as it reads now,
  keeping what was changed since ("new lyric!" back to "old lyric!", not to
  "old lyric"), and give the person the page. Once they say they are done,
  call `apply_edits` with the review folder and report what it wrote, as in
  steps 4 to 7.

## 9. Leave a note

Write a short note beside the review folder. It lists what changed (song,
slide, before, after), the backups, how to restore, and anything seen but not
changed.
