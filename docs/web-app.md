# The web app

**<https://presenter-garage.eusebius.tech/>**

The app runs entirely in the browser. No server, no upload: your workspace
never leaves the machine. The [MCP server](mcp-server.md) is different, because it hands
what it reads to an AI assistant.

## Presentations

Checks the text of every presentation in a workspace — a whole folder of `.pro`
files at once. It finds the things nobody spots by opening thirty songs one at
a time: a space at the start of a line that shifts it right on screen, a space
at the end that spoils centring, a doubled space, and lines that show nothing
while still taking up room.

Trailing punctuation is checked too — commas, semicolons and full stops — each
switched on separately, since whether they belong on a slide is a matter of
house style and not one decision: a workspace of 24,000 lines ends nearly a
thousand of them with a full stop and 43 with a semicolon, so a house that
strips commas may well keep the full stop that closes a verse. A line ending
in an ellipsis is left alone either way: that is a line running on into the
next slide, which is the opposite of the problem.

It can also put them right. Every fix is shown first as the line is now and
as it would read, one row per line and a tick beside each, so nothing is
changed that you have not looked at. In Chrome and Edge the corrected files go
back into the folder — but only after you have downloaded a zip of those files
exactly as they stand, which the button insists on. Everywhere else, the
corrected presentations come as a zip for you to move into place yourself, and
your workspace is not touched at all.

Behind that, before each file is written: it is checked against the schema,
and the bytes about to be written are decoded again and compared with what was
promised. Anything that fails either check is left exactly as it was and named
in the results. The check is of those bytes in memory: the file is not read
back from disk once written.

## Media Bin

Compares and audits **media-bin playlists** — the file named `Media` inside
your ProPresenter folder's `Playlists` directory. (`Media` at the top level of
that folder is the media *assets*; the playlist document is the one under
`Playlists`.) Load one file to audit it; load two to see exactly what changed
between them, bring changes from one side into the other, and export the
result as a new file.

## What your browser can do

Reading works everywhere. Writing back does not: Chrome and Edge can be given
access to a folder and save fixes into it, while Safari and Firefox can only
read copies — they offer no way back to the original files, so there the fixes
arrive as a zip instead. Both routes are offered automatically; you do not
choose between them.

Permission to read a folder can lapse when you close the last tab, unless you
allowed it on every visit. Where it has lapsed, a folder chosen on an earlier
visit is offered as a button to grant it again.

## Languages

English and French. The default comes from the device — `navigator.languages`
in preference order, ignoring region subtags, so a machine configured as
`[de, fr, en]` gets French rather than falling through to English. A switcher
top right overrides it and the choice is remembered, for the case the device
cannot express: a French operator on an English-configured booth machine.
