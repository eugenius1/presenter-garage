/**
 * English strings. This file is the canonical shape -- every other locale is
 * typed against it, so a missing or misspelled key fails the build rather than
 * silently rendering the key name.
 *
 * Counts use `plural`: [singular, plural]. Placeholders are `{name}`.
 */
export const en = {
  meta: {
    localeTag: "en",
    name: "English",
    quoteOpen: '"',
    quoteClose: '"',
    /** Separator before a value. French requires a narrow no-break space. */
    colon: ": ",
  },

  app: {
    title: "Presenter Garage",
    offline: "Runs on your device",
    offlineHelp: "Files are read in your browser. Nothing is uploaded.",
    schemaHelp: "{files} proto files, built {date}",
    languageLabel: "Language",
    toolLabel: "Tool",
    themeLabel: "Appearance",
    copyright: "\u00a9 {years}",
    licence: "Open source",
    footnoteBefore: "Schema {version} from",
    footnoteLink: "greyshirtguy/ProPresenter7-Proto",
    footnoteAfter: "Not affiliated with Renewed Vision.",
  },

  assistants: {
    heading: "For AI assistants",
    lead:
      "Let an assistant such as Claude read your ProPresenter workspace from disk, run these checks on it, and fix slide text once you tick each line. It reads nothing outside the folders you choose, and backs up every file before changing it.",
    privacy:
      "Unlike this page, it does not keep what it reads on your computer: slide text, notes and file names go into your conversation with the assistant.",
    desktopHeading: "Claude Desktop",
    desktopDownload: "Download the extension (.mcpb)",
    desktopHelp: "Open it with Claude Desktop. It reads the workspace ProPresenter uses, and opens another once you approve.",
    cliHeading: "Claude Code and other MCP clients",
    cliHelp: "Run this in a terminal. Needs Node 20 or later.",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Select the command and copy it",
    guide: "Full set-up guide",
  },


  fidelity: {
    identical: "lossless",
    equivalent: "lossless*",
    lossy: "lossy — do not export",
    identicalHelp: "Re-encoding this file reproduces it byte for byte, so exporting is safe.",
    equivalentHelp:
      "Re-encoding changes the byte layout but not the content, so nothing would be lost on export.",
    lossyHelp:
      "Re-encoding this file loses content — it contains something the schema does not cover. Exporting could corrupt your media bin.",
  },

  errors: {
    empty: "That file is empty.",
    notProtobuf: "Not a ProPresenter playlist file (protobuf decode failed: {reason})",
    wrongPlaylistType: "This is a {actual} playlist, not a {expected} playlist.",
    playlistType: {
      unknown: "unknown",
      presentation: "presentation",
      media: "media",
      audio: "audio",
    },
    /** Appended by a tool that knows which file it wants. */
    pickFileHint: 'Pick the file named "{filename}" from your ProPresenter folder.',
  },



  diff: {
    summary: "Summary",
    identical: "The two files describe an identical media bin.",
    changeCount: ["{n} change across {from} → {to} items.", "{n} changes across {from} → {to} items."],
    playlistStructure: "Playlist structure",
    changes: "Changes",
    method:
      "Matched on item UUID first, then on media path. Comparison ignores the stored absolute paths, so moving a workspace between machines or folders is not reported as a change.",
    pathMatch: "path match",
    pathMatchHelp: "matched on file path, not UUID",
    inPlaylist: "in {playlist}",
    root: "(root)",
    unmodified: "unmodified",
    wasIn: "was in {playlist}",
    nowIn: "now in {playlist}",
    types: {
      added: "Added",
      removed: "Removed",
      moved: "Moved",
      renamed: "Renamed",
      relinked: "Relinked",
      restyled: "Restyled",
      retimed: "Retimed",
    },
    explain: {
      added: "media present in the newer file only",
      removed: "media present in the older file only",
      moved: "same media, different playlist",
      renamed: "same media, different label in ProPresenter",
      relinked: "same item, now pointing at a different file",
      restyled: "same media, changed mirroring, crop or effects",
      retimed: "same media, changed playback or transition settings",
    },
    playlistTypes: {
      added: "new playlist",
      removed: "playlist no longer present",
      renamed: "renamed",
      recreated: "deleted and made again — {before} items before, {after} after",
    },
    /** Tag for a playlist that was deleted and recreated under the same name. */
    recreated: "Recreated",
  },

  playback: {
    transitionDuration: "transition duration",
    playbackBehavior: "playback",
    endBehavior: "end behaviour",
    timesToLoop: "loop count",
    loopTime: "loop time",
    softLoop: "soft loop",
    markerCount: "markers",
    effectCount: "effects",
    seconds: "{n}s",
    none: "—",
    yes: "yes",
    no: "no",
  },

  mods: {
    mirroredHorizontally: "mirrored horizontally",
    mirroredVertically: "mirrored vertically",
    rotated: "rotated {degrees}°",
    blurred: "blurred",
    alphaInverted: "alpha inverted",
    cropped: "cropped",
    effect: "effect: {name}",
    effectOff: "effect: {name} (off)",
  },

  mediaBin: {
    heading: "Media bin",
    appOn: "ProPresenter {version} on {platform}",
    items: "Items",
    playlists: "Playlists",
    video: "Video",
    image: "Image",
    audio: "Audio",
    other: "Other",
    modified: "Modified",
  },

  audit: {
    heading: "Findings",
    method:
      "Two entries count as duplicates only when they share a file and an identical set of modifications. Same file with different mirroring, cropping or effects is a deliberate variant, listed separately.",
    nothing: "Nothing worth flagging.",
    more: ["{n} more", "{n} more"],

    withinPlaylist: "Repeated inside one playlist",
    withinPlaylistWhy:
      "The same file with the same modifications appears more than once in a single playlist. Rarely deliberate.",
    labelled: "labelled {labels}",
    allWith: "all with: {mods}",

    crossPlaylist: "Identical entries across playlists",
    crossPlaylistWhy:
      "One file, one set of modifications, reachable from several playlists. Usually deliberate categorisation — but where the labels disagree it is worth checking which name is the right one.",

    variants: "Variants of one file",
    variantsWhy:
      "These entries share a source file but each applies its own modifications, so they are genuinely different content. Not a problem — shown because ProPresenter itself gives you no way to see which variants exist.",
    unnamed: "(unnamed)",

    locations: "Inconsistent stored locations",
    locationsWhy:
      "Items record different absolute roots, meaning the workspace has moved between folders, user accounts or machines. Harmless in itself — ProPresenter resolves media through the relative path — and this tool compares on the relative path for exactly that reason.",
    locationCount: ["{n} item", "{n} items"],

    external: "Media on external volumes",
    externalWhy:
      "These resolve against a named drive rather than the ProPresenter folder. They go missing whenever that drive is not mounted.",

    empty: "Empty playlists",
    emptyWhy: "Playlists holding no media and no sub-playlists.",

    hidden: "Hidden items",
    hiddenWhy: "Marked hidden in ProPresenter, so they will not show in the bin.",

    nameMismatch: "Label differs from filename",
    nameMismatchWhy:
      "Unmodified entries whose label does not resemble the file they point at. Renaming is normal, so most of these are fine — occasionally it is the trace of a mis-linked item.",
  },

  browse: {
    heading: "Browse",
    subtitle: "{items} across {playlists}.",
    items: ["{n} item", "{n} items"],
    playlists: ["{n} playlist", "{n} playlists"],
    search: "Search items, filenames or playlists…",
    matches: ["{n} match", "{n} matches"],
    itemCount: ["{n} item", "{n} items"],
    subCount: ["{n} sub-playlist", "{n} sub-playlists"],
    empty: "empty",
    unnamed: "(unnamed)",
  },

  themes: {
    system: "System",
    light: "Light",
    dark: "Dark",
  },

  tools: {
    presentations: {
      name: "Presentations",
      tagline: "Check the text of every presentation in a workspace",

      pickFolder: "Choose a folder…",
      pickFiles: "Choose .pro files…",
      scanning: "Reading {n}…",
      chooseHint:
        "Pick your ProPresenter folder, or its Libraries folder. Everything inside is read in your browser; nothing is uploaded.",
      readwriteNote:
        "This browser can read the folder and save fixes back to it.",
      readonlyNote:
        "This browser can read a folder but cannot write to it. Safari and Firefox offer no way back to the original files — use Chrome or Edge if you want fixes saved in place.",
      unavailableNote:
        "This browser cannot read a folder. Pick the .pro files individually instead.",

      found: ["{n} presentation", "{n} presentations"],
      noneFound: "No .pro files found in {folder}. Presentations live in the Libraries folder of a ProPresenter workspace — pick that, or the workspace itself.",
      pickerFailed:
        "The folder picker was unavailable, so the files were read as copies instead. Fixes cannot be saved back this way.",
      summary: "Summary",
      changeFolder: "Change",
      clearFolder: "Clear",
      remembered: "{folder} was open last time.",
      reconnect: "Reopen {folder}",
      reconnectWhy:
        "Permission to read the folder lapsed when the tab closed. Reopening needs one click.",
      forgetFolder: "Forget this folder",
      clean: "No text problems found.",
      issuesFound: ["{n} problem in {files}", "{n} problems in {files}"],
      inFiles: ["{n} file", "{n} files"],
      slidesAndBoxes: "{slides} slides · {empty} empty text boxes",
      problems: {
        empty: "This file is empty.",
        notPresentation:
          "This is a text file, not a ProPresenter presentation. Chord charts use the .pro extension too, so a ChordPro or OnSong file sitting in a library looks like one until it is opened.",
        unreadable: "Could not be read: {reason}",
      },

      slide: "slide {n}",
      line: "line {n}",
      kinds: {
        leadingSpace: "Leading space",
        trailingSpace: "Trailing space",
        blankLine: "Blank line",
        paddingLine: "Blank line at the edge",
        repeatedSpace: "Double space",
        trailingComma: "Trailing comma",
        trailingSemicolon: "Trailing semicolon",
        trailingFullStop: "Trailing full stop",
      },
      why: {
        leadingSpace: "The line begins with a space, which shifts it right on screen.",
        trailingSpace: "The line ends with a space. Invisible in the editor, but it affects centring.",
        blankLine: "A line between two lines of text that shows nothing — it leaves a gap on the slide.",
        paddingLine:
          "An empty line before the first line of text in the box or after the last. A trailing one nudges centred text upwards.",
        repeatedSpace: "Two or more spaces in a row inside the line.",
        trailingComma:
          "The line ends with a comma. Fine in prose, but it reads oddly at the end of a slide.",
        trailingSemicolon:
          "The line ends with a semicolon, which almost never survives being broken across slides.",
        trailingFullStop:
          "The line ends with a full stop. A line trailing off into the next slide is written with an ellipsis, which is left alone.",
      },
      emptyBoxesNote:
        "Text boxes with no text at all are counted, not listed: ProPresenter themes leave them on slides as a matter of course.",
      optionalChecks: {
        trailingComma: "Also look for trailing commas",
        trailingSemicolon: "Also look for trailing semicolons",
        trailingFullStop: "Also look for trailing full stops",
      },
      optionalWhy: {
        trailingComma:
          "Off by default: a comma at the end of a line is ordinary punctuation, and whether it belongs on a slide is a matter of house style.",
        trailingSemicolon:
          "Off by default, and rare: 43 lines in a workspace of 24,000 end with one.",
        trailingFullStop:
          "Off by default, and much the commonest of the three: a house that strips commas may well keep the full stop that ends a verse.",
      },
      showAll: "Show all {n}",

      fix: "Fix these",
      fixHint:
        "Nothing is written until you have a backup and have chosen what to change. Every change is shown as it is now and as it would be.",
      fixable: ["{n} fix can be made", "{n} fixes can be made"],
      inFilesFix: ["in {n} file", "in {n} files"],
      selectAll: "Select all",
      selectNone: "Select none",
      selectFile: "Select every fix in this file",
      tickedFixes: ["{ticked} of {n} fix ticked", "{ticked} of {n} fixes ticked"],
      macroOff: "{name} (off)",
      noTextOnSlide: "no text on this slide",
      becomes: "becomes",
      now: "now",
      /** Said before a marked part of a changed line, to a screen reader. */
      marked: { removed: "removed:", added: "added:" },
      lineRemoved: "the line is removed",
      noFixFor: "No automatic fix — this line has to be edited in ProPresenter.",
      macroFix: {
        tag: "Missing macro",
        label: "add macro {name}",
        none: "{name} cannot be added here: {reason}.",
        off: "{name} is on this slide, switched off: switch it on in ProPresenter.",
      },
      downloadBackup: "Download a backup first",
      backupCount: ["Backs up {n} file", "Backs up {n} files"],
      backupDone: "Backed up as {name}.",
      backupStale: "Your selection now covers files the backup does not. Download it again.",
      backupWhy:
        "A zip of the files as they are now, saved to your downloads. Keep it until you have opened the songs in ProPresenter and are happy with them.",
      applyFixes: ["Make {n} fix", "Make {n} fixes"],
      applying: "Saving {n}…",
      backingUp: "Backing up {n}…",
      fixing: "Fixing {n}…",
      progressCount: "{done} of {total}",
      fixedFiles: ["{n} file fixed", "{n} files fixed"],
      fixedNone: "Nothing was changed.",
      fixFailed: ["{n} file was left alone", "{n} files were left alone"],
      downloadFixed: "Download the fixed files",
      downloadFixedWhy:
        "This browser cannot write to the folder, so the fixed presentations come as a zip instead. Put each one back where it came from yourself, keeping the originals until you are happy with them.",
      downloadedFixed: "Saved as {name}. Your workspace has not been touched.",
      permissionNeeded:
        "Saving needs permission to write to the folder. Choose the folder again and allow editing.",
      // The team's rules: loaded from a rules.json, or in the desktop app from
      // the team's own folder. Findings are listed, never fixed from here.
      teamRules: {
        title: "Team rules",
        hint: "Load the rules.json your team compiled from its RULES.md. What the rules find is listed below the fixes. A macro a slide lacks is offered among the fixes, to add; nothing else is changed from it.",
        load: "Load rules.json…",
        useTeam: "Use the team's rules",
        clear: "Stop using rules",
        loaded: "Rules in use: {name}",
        loadedTeam: "The team's rules, from {file}",
        notJson: "This file is not JSON: {reason}",
        problems: "These rules cannot be used:",
        stale: "RULES.md has changed since rules.json was compiled from it, so these rules may be out of date. Ask your agent to compile it again.",
        defaulted: "RULES.md has not been compiled into a rules.json yet, so only the default text checks are used.",
        none: "No RULES.md or rules.json was found in Documents/PresenterGarage, or in the folder the app was started from.",
        error: "The team's rules could not be loaded: {message}",
        findings: ["{n} finding by the rules", "{n} findings by the rules"],
        lists: "ProPresenter's own lists of groups and macros were not all there, so some rules had less to check against:",
        stylesNotRead: "This app does not read ProPresenter's themes, so the rules comparing slides with a theme's style found nothing here: {rules}. The MCP server and the command line run them.",
        nothingFound: "The rules found nothing to report.",
      },
      // The desktop app, which reads and writes the folder itself.
      served: {
        chooseHint:
          "This is the workspace Claude has open, read on this computer; nothing is uploaded. To read another, ask Claude to open it.",
        note: "Served by Claude's MCP server, and read-only: nothing on this page changes a file.",
        readAgain: "Read again",
        fixWhy:
          "Nothing is written from this page. To make these changes, ask Claude to plan them for review: you choose each one on the review page it opens, and only what you chose is written, every file backed up first.",
      },
      native: {
        chooseHint:
          "Pick your ProPresenter folder, its Libraries folder, or one of the ProPresenter 22 workspaces below. Everything is read on this computer; nothing is uploaded.",
        note: "The app reads the folder directly and saves fixes in place, backing up every file before it changes.",
        workspaces: "ProPresenter 22 workspaces on this computer",
        open: "Open",
        inUse: "the one ProPresenter opens",
        cloud: "synced with ProPresenter Cloud",
        closeProPresenter:
          "This is a ProPresenter 22 workspace. Quit ProPresenter before saving: while it has the workspace open, nothing is written.",
        backupWhy:
          "Each file is copied to the app's backup folder and checked before it changes. A file that changed since it was read is left alone.",
        backedUpTo: "The files as they were are in {folder}.",
        showBackups: "Show backups",
        backupsUnshown: "The backup folder could not be opened. It may have been moved or removed; the path above is where the backups were made.",
        truncated:
          "This folder holds more presentations than are read at once, so not all of them are listed. Pick the Libraries folder, or one library, instead.",
      },
      // The desktop app's view of a ProPresenter 22 presentation's past: read only.
      history: {
        title: "Revision history",
        intro:
          "A ProPresenter 22 workspace keeps every presentation's whole history. Pick one to see who changed it and when, what it said at any revision, and what changed between two. Nothing is changed.",
        pick: "Type to find a presentation",
        loading: "Reading its history…",
        error: "Its history could not be read: {message}",
        revisions: ["{n} revision", "{n} revisions"],
        showOpened: "Show the revisions that only opened the song",
        opened: "opened only",
        saves: ["{n} save", "{n} saves"],
        show: "Show",
        refresh: "Refresh",
        noLink: "none",
        changes: "Changes",
        clocks:
          "Each time is by the clock of the computer that saved it. Revisions are listed in the order they were made, which ProPresenter records whatever the clocks say.",
        atUpgrade: "at the upgrade",
        by: {
          upgrade: "Upgrade to ProPresenter 22",
          propresenter: "ProPresenter",
          presenterGarage: "Presenter Garage",
          thisComputer: "This computer",
          otherComputer: "Another computer ({peer})",
        },
        slidesAt: "The slides, {when}",
        compareWith: "Compare with",
        compareNone: "nothing",
        comparing: "{from} → {to}",
        noTextChanges: "The words and macros on every slide are the same.",
        noStructureChanges: "The groups, the order of the slides and the arrangements are the same.",
        structureTitle: "Groups, slides and arrangements",
        noSlides: "This revision holds no slides.",
        lineBreak: "line break",
        slideSplit: "the slide ends here on this side only",
        slideAt: "slide {slide}",
        slideInGroup: "slide {slide} ({group})",
        noGroup: "(no group)",
        structure: {
          groupAdded: "Group added: {name}",
          groupRemoved: "Group removed: {name}",
          groupRenamed: "Group renamed: {from} → {to}",
          groupRecoloured: "Group {name} recoloured: {from} → {to}",
          groupRelinked: "Group {name} tied to another configured group: {from} → {to}",
          groupsReordered: "Groups reordered: {from} → {to}",
          slideAdded: "Slide added: {at}",
          slideRemoved: "Slide removed: {at}",
          slideMoved: "Slide moved: {from} → {to}",
          macroAdded: "Macro {macro} added to {at}",
          macroRemoved: "Macro {macro} removed from {at}",
          macroOn: "Macro {macro} switched on at {at}",
          macroOff: "Macro {macro} switched off at {at}",
          macrosReordered: "Macros reordered on {at}: {from} → {to}",
          arrangementAdded: "Arrangement added: {name}",
          arrangementRemoved: "Arrangement removed: {name}",
          arrangementRenamed: "Arrangement renamed: {from} → {to}",
          arrangementChanged: "Arrangement {name}: {from} → {to}",
        },
      },
      // Why a desktop run wrote nothing at all.
      // Said before a person chooses changes to a ProPresenter Cloud workspace: both, where nothing before says Cloud;
      // `cloudWrite` alone after a heading that does, as the MCP server's confirmations have.
      cloudIntro: "This is a ProPresenter Cloud workspace.",
      cloudWrite:
        "If the same text box was changed on another computer and that change has not synced here yet, only one of the two changes survives the next sync: one side's whole text box replaces the other's, and the other change is lost without a word from ProPresenter. The one made later does not necessarily survive. If anyone may be editing these songs elsewhere, let ProPresenter sync this workspace first.",
      runRefusals: {
        propresenterOpen:
          "ProPresenter has this workspace open, so nothing was written: a change made under it would be lost the next time it saves. Quit ProPresenter and save again.",
        unverifiedWorkspace:
          "This workspace's format is not one the app has been checked against, so nothing was written. Make the change in ProPresenter itself.",
        failed: "Nothing was written: {detail}",
      },
      entriesBroken: "its playlist entries could not be made to follow it, so they still name its old path; the playlists' backup is with this run's",
      refusals: {
        lossy:
          "this file uses something the schema does not cover, so saving it could lose data",
        unreadable: "this file could not be read",
        unchanged: "nothing was selected in this file",
        verifyFailed: "the result did not read back as expected, so it was not saved",
        writeFailed: "the folder would not accept the file",
        stale: "this file changed since it was scanned, so the fix no longer fits it",
        moved: "this file is no longer where it was, or is now reached through a symlink",
        backupFailed: "a backup could not be made and checked, so this file was not written",
        readBackFailed: "the file on disk does not hold what was written; restore it from the backup",
        attributeRanges:
          "a text box has formatting that cannot be moved with its text without guessing, so nothing was written",
        rolledBack: "another presentation in the same workspace could not be written, so none in it were",
        notBackedUp:
          "this file is not in the last backup, or has changed since it was taken, so it was not written: download a backup again",
        newContainer:
          "the change would copy something in this ProPresenter 22 document that cannot be copied exactly as it is, such as a value holding whole numbers of two kinds, so it was left alone",
        noTemplate:
          "this ProPresenter 22 playlist library holds no entry or playlist of that kind to copy a new one from, besides any this plan removes or changes: add one in ProPresenter first, or plan this change on its own, then plan again",
        documentShape:
          "this ProPresenter 22 document does not hold what the change edits where or as it was read, so it was left alone",
        unsynced:
          "this Cloud presentation has changes ProPresenter has not sent to Cloud yet. Open ProPresenter, resume Cloud sync if it is paused, let it sync, quit it, and try again",
        needsChange:
          "a change chosen needs another that was not chosen: a group is dropped only once every slide it holds is moved or removed, so nothing was written",
        restyleAlone:
          "a slide given a style's look is restyled on its own, with no other change to the same presentation, so nothing was written",
        renameAlone: "a presentation is renamed on its own, with no other change to it, so nothing was written",
        renameInCloud:
          "a presentation of a ProPresenter 22 Cloud workspace cannot be renamed here yet, since how its other computers learn of a new name has not been seen; rename it in ProPresenter",
        moveAlone: "a presentation is moved on its own, with no other change to it, so nothing was written",
        moveInCloud:
          "a presentation of a ProPresenter 22 Cloud workspace cannot be moved to another library here yet, since how its other computers learn of a new path has not been seen; move it in ProPresenter",
        nameTaken: "a presentation of that name is already in the library it would be in, so it was left as it was",
        notRemoved:
          "the presentation was written at its new path, but the old file could not be taken away, so the new one was taken away instead and nothing changed",
        inPlaylist:
          "a playlist plays it now, and ProPresenter finds a playlist's songs by their path, so it was left as it was",
        playlistsUnread: "the playlists could not be read, so whether one plays it cannot be told, and it was left as it was",
        playlistsUnwritten: "the playlist entries that play it could not be made to follow it, so its path was not changed either",
        noneFollowed: "no song its entries were to follow was renamed or moved, so they were left as they were",
        followsAstray: "an entry once followed would not have opened its song at its new path, so the playlists were left as they were",
        libraryUnwritten: "the workspace's library list could not follow it to its new name or its new library, so it was left as it was",
        playlistsAway: "a playlist library of the workspace is not on this computer, so whether one plays it cannot be told, and it was left as it was",
        keptChanged: "the copy of the same song kept as it is is no longer as its set was shown, so this one was not marked; mark them again",
        propresenterRunning: "ProPresenter is running, and saves its playlists over these changes when it quits; quit it and apply again",
        locked: "another Presenter Garage write was replacing it at the same moment, so it was left as it was; plan it again once that one finishes",
        notFlushed:
          "its folder could not be flushed to disk, so a power cut just now could undo the change, or leave a renamed or moved file under both names, or neither; the backup holds it",
      },
      // Why a box's formatting cannot be moved with its text, said after `refusals.attributeRanges`.
      rangeRefusals: {
        malformed: "a formatting range in it ends before it starts",
        typedAtEdge:
          "text would be added right at the edge of formatting that covers only part of the line, and whether the new text takes it is a guess",
        replacedAcrossEdge:
          "new text would replace where formatting over part of the line starts or ends, and where it starts or ends in the new text is a guess",
        addedLine:
          "a line would be added where it takes formatting ProPresenter was not seen carrying over to a new line, such as an original font or font size, or inside formatting that does not cover the line it goes beside, and whether the new line takes it is a guess",
        dependsOnChoice:
          "how the formatting falls on a line depends on whether another change at or near it is chosen, so it cannot be shown for every choice; plan those changes separately",
      },
      // Why a change asked for in words, rather than found by a check, cannot be made.
      editRefusals: {
        noSuchLine: "there is no such text box or line",
        duplicate: "two changes name the same line",
        unchanged: "the line already reads that",
        notOneLine: "the text holds a line break or another control character, so it cannot sit on one line",
        onlyLine: "the only line of a text box cannot be removed, only emptied",
        lastLines:
          "the last line of a text box can be removed only while the line before it stays: remove the last line in one plan, then the line that is then last in another -- unless it is then the box's only line, which can only be emptied",
        emptyLine: "an added line needs some text: a blank line between two others is what the blank-line check reports",
        besideRemoved: "a line cannot be added beside a line the same plan removes, since it would take that line's formatting",
        unsupported: "the change would not read back as asked once written, so it is not offered",
      },
      // Why a structural change (a group renamed, a macro swapped) could not be planned.
      structureRefusals: {
        noSuchGroup: "there is no such group",
        noSuchSlide: "there is no such slide",
        duplicate: "two changes name the same group, or the same macro on one slide",
        unchanged: "it is already that",
        badName: "a group name needs some text, on one line",
        noSuchMacro: "the slide triggers no macro by that name or uuid",
        ambiguousMacro: "that names more than one macro",
        noMacroList: "ProPresenter's configured macros could not be read, so no macro can be put on a slide",
        unknownMacro: "no configured macro has that name or uuid",
        macroCollection: "the slide records which collection its macro is in, and the new macro is in no collection",
        noGroupList: "ProPresenter's configured groups could not be read, so whether the new name brings a colour or a tie to a configured group cannot be told",
        ambiguousGroup: "two configured groups go by that name",
        groupTie: "the group is tied to a configured group, and the configured group of that name has no uuid to tie it to",
        noIdentification: "the slide's macro records no uuid or name of its own to replace or take off",
        noTemplate: "no slide of this presentation triggers a macro to copy how a macro is stored from; add the first one in ProPresenter",
        noTextBox: "the slide a new one is made from has no text box to put its words in",
        badText: "a new slide needs at least one line, each on one line, with no line breaks or other control characters",
        slideText: "the text box of the slide a new one is made from cannot be made to read those words",
        placement: "the slides are not each in exactly one group, once, so where a slide is or would go is not plain",
        noUuid: "a slide, group or action the change names has no uuid",
        noPlace: "no place was given for the slide, or the slide to put it before is not in the group named",
        conflict: "another change in the plan moves, removes or drops what this one needs; plan them separately",
        notEmpty: "the group still holds slides once the plan's other changes are made",
        referenced: "something else in the presentation points at it, and would be left pointing at nothing",
        notASlide: "it is not a slide, so it has no look to change",
        noStyleBox: "the style has no text box to put words in",
        moreText: "it has more boxes of words than the style has room for, and the words of the others would be lost",
        changed: "the presentation changed while the restyle was being planned; plan it again",
        restyleAlone: "a slide given a style's look is restyled on its own: plan no other change to the same presentation with it",
        renamedSince: "the group is no longer named as it was when it was found; plan it again",
        notConfigured: "no configured group is named that any more, as renaming every group of one name needs; plan it again",
        badFileName:
          "that cannot be a file's name on both macOS and Windows: it needs some text, none of / \\ : < > \" | ? * or a control character, no space at either end, no dot at its start or end, no .pro of its own (the extension is kept), no name Windows keeps for a device (CON, NUL, COM1...), and at most 255 bytes with its extension",
        caseOnly: "the new name differs only in capitals or in how its accents are encoded, which most disks read as the same name; rename it in ProPresenter",
        nameForm:
          "its accents could be kept composed or decomposed, and which ProPresenter 22 keeps for a name it is given has not been seen, nor does the old name say; rename it in ProPresenter",
        renameAlone: "a presentation is renamed on its own: plan no other change to it with the rename",
        noFile: "the presentation's file name is not known, so it cannot be renamed or moved",
        moveAlone: "a presentation is moved on its own: plan no other change to it with the move",
        noLibrary: "the presentation is not straight inside a library's folder (Libraries/<library>/), so it has no library to move it from",
        badLibrary: "that is not a library's name: give one list_libraries names, without any / or \\",
        sameLibrary: "the presentation is in that library already",
      },
    },
    mediaBin: {
      name: "Media Bin",
      tagline: "Compare and audit media-bin playlists",

      baseline: "Baseline",
      compare: "Compare against",
      baselineHint: "Drop your Media file here, or click to pick it",
      compareHint: "Optional — drop a second Media file to see what changed",
      baselineSuffix: "(baseline)",
      pickFileHint:
        'Pick the file named "Media" from the Playlists folder of your ProPresenter workspace.',

      startHeading: "Load a Media playlist file to begin",
      whereIntro:
        "It is the file named Media, with no extension, in the Playlists folder of your ProPresenter workspace.",
      whereWindows: "Windows",
      whereMac: "macOS",
      whereLegacy: "ProPresenter 19 and below, either platform",
      whereWorkspaceNote:
        "ProPresenter 20 moved the workspace out of Documents. The folder shown as {placeholder} is named after your workspace — usually ProPresenter unless you renamed it.",
      oneOrTwo: "One file gives you an audit. Two files give you a diff.",

      replace: "Replace",
      items: ["{n} item", "{n} items"],
      playlists: ["{n} playlist", "{n} playlists"],
      appOn: "ProPresenter {version} · {platform}",

      diffDisabled: "Load a second file to compare",
      tabs: {
        diff: "Diff",
        audit: "Audit",
        browse: "Browse",
        reorganise: "Reorganise",
      },

      merge: {
        heading: "Bring changes across",
        intro:
          "Pick changes and apply them to one side, then export it. The file you load is never written to — export produces a separate copy.",
        direction: "Apply to",
        intoBaseline: "Baseline ({filename})",
        intoCompare: "Compare ({filename})",
        selectAll: "Select all",
        selectNone: "Clear selection",
        selected: ["{n} change selected", "{n} changes selected"],
        applyAndExport: "Apply and export",
        blocked: ["{n} change cannot be applied", "{n} changes cannot be applied"],
        blockedWhy: "Their entry could not be found in the file it came from.",
        blockedDestructive:
          "A recreated playlist cannot be brought across: it would mean deleting this side's playlist and everything in it.",
        blockedMoved:
          "A playlist moved into another group cannot be brought across yet: only its name could be, and it would stay where it is.",
        willCreate: ["Creates {n} playlist: {names}", "Creates {n} playlists: {names}"],
        exportBlocked:
          "That side cannot be exported: re-encoding it loses content the schema does not cover.",
        exportedAs: "Exported as {filename}. Check it in ProPresenter before replacing anything.",
        failed: "Those changes could not be applied together: {reason}",
        nothingSelected: "Nothing selected.",
      },

      reorganise: {
        heading: "Reorganise",
        intro:
          "Changes are collected here and applied only when you export. Your original file is never written to — export produces a separate copy for you to put in place yourself.",
        pending: ["{n} pending change", "{n} pending changes"],
        none: "No changes yet.",
        undo: "Undo last",
        discard: "Discard all",
        exportFile: "Export file",
        exportBlocked:
          "This file cannot be exported: re-encoding it loses content the schema does not cover.",
        exportedAs: "Exported as {filename}. Check it in ProPresenter before replacing anything.",
        broken:
          "These changes no longer apply to this file. Undo the last one, or discard them all.",

        quickFixes: "Quick fixes",
        quickFixesWhy:
          "Built from the audit. Each one queues ordinary changes you can review and undo below.",
        removeDuplicates: ["Remove {n} duplicate entry", "Remove {n} duplicate entries"],
        removeDuplicatesWhy:
          "Keeps the first of each entry repeated inside a single playlist, with identical modifications.",
        removeEmpty: ["Remove {n} empty playlist", "Remove {n} empty playlists"],
        removeEmptyWhy: "Playlists holding no media and no sub-playlists.",
        showAffected: "Show what this changes",
        affectedItem: "{name} — in {playlist}",
        viewInAudit: "See in Audit",
        keeping: "keeping {name}",
        differentName: "different name — check which to keep",
        nothingToFix: "The audit found nothing to fix automatically.",

        rename: "Rename",
        remove: "Remove",
        moveUp: "Move up",
        moveDown: "Move down",
        moveTo: "Move to…",
        renameItemPrompt: "New name for this item",
        renamePlaylistPrompt: "New name for this playlist",
        removePlaylistConfirm:
          "Remove {name} and the {n} items in it? You can still undo this before exporting.",
        emptyPlaylist: "empty",
      },
    },
  },

  // Folding songs away, on the review page and in the web app's findings.
  collapse: {
    collapseAll: "Collapse all",
    expandAll: "Expand all",
  },

  review: {
    title: "Choose the slide edits to make",
    titleSnapshot: "Slide edits reviewed",
    intro:
      "Every change is shown as the line reads now and as it would read, among the slides around it. Untick any to leave it as it is, and say why in its note if you like: Claude reads the notes. Your choices are saved as you go. When you are done, tell Claude to apply them.",
    introSnapshot:
      "A read-only copy of a review of slide edits: every change as the line read and as it would read, ticked or not, with the notes left on it.",
    selectAll: "Select all",
    deselectAll: "Deselect all",
    selectFile: "Select all in this presentation",
    deselectFile: "Deselect all in this presentation",
    saveCopy: "Save a read-only copy",
    chosen: ["{chosen} of {n} change chosen", "{chosen} of {n} changes chosen"],
    // The whole review's choices, beside its count at the top.
    chosenAll: "Chosen: {what}",
    loading: "Loading the review…",
    saving: "Saving…",
    saved: "All choices saved",
    notSaved: "Not saved: ask Claude to reopen this review. {reason}",
    cannotShow: "This review cannot be shown: {reason}",
    copySaved: "Saved a read-only copy as {file}",
    copyFailed: "No copy was saved: {reason}",
    asOf: "Choices as of {at}. To change them, ask Claude to open this review.",
    change: "Change {n}: {where}",
    // An entry following a song renamed or moved, which has no tick box of its own: chosen with that change.
    withChange: "written with change {n}",
    written: "written",
    needNewPlan: "its presentation was written since: plan it again to make it",
    unread: "written, but it did not read back as written: see the run below, and restore from the backup",
    addedBefore: "added before",
    addedAfter: "added after",
    styling: "Styling: {list}",
    note: "note",
    notePlaceholder: "Note (why, or what else)",
    noteOn: "Note on change {n}",
    run: ["{at}: {written} of {n} presentation written", "{at}: {written} of {n} presentations written"],
    runRunning: "{at}: an apply is under way. Load the page again to see what it wrote.",
    // An apply's lock held by another process: another server's apply, or one that stopped and left it.
    runElsewhere: "{at}: an apply may be under way in another server: its lock was taken at {lockAt} by process {pid}. Load the page again once it finishes. If none is running, ask Claude to plan again.",
    unknownTime: "an unknown time",
    unknownProcess: "unknown",
    runUnsaved: "{at}: an apply's outcome was not saved. It may have written some of its presentations, so look at them; nothing more can be applied from this review. Ask Claude to plan again.",
    runUnsavedPlaylists: "{at}: an apply's outcome was not saved. It may have written the playlist library, any of the changes it chose, so look at the playlists in ProPresenter; nothing more can be applied from this review. Ask Claude to plan again.",
    runUnsavedBoth: "{at}: an apply's outcome was not saved. It may have written some of its presentations, and the playlist library, any of the changes it chose, so look at both in ProPresenter; nothing more can be applied from this review. Ask Claude to plan again.",
    writtenBut: "{name}: written, but {why}",
    notWritten: "{name}: not written ({why})",
    pageTitle: "Review: {name}",
    pageTitleMany: ["Review: {n} presentation", "Review: {n} presentations"],
    details: "Details",
  },

  // A planned change, as the person choosing it reads it: in the confirmation form and on the review page.
  change: {
    quoteOpen: "\u201c",
    quoteClose: "\u201d",
    slide: "slide {n}",
    slides: "slides {list}",
    noSlides: "no slides",
    group: "group {n} {name}",
    noColour: "none",
    macroOff: "{name} (off)",
    none: "none",
    noUuid: "no uuid",
    uuid: "uuid {uuid}",
    named: "{name} ({uuid})",
    // Where a change is, for its tick box's title.
    lineAt: "text box {box}, line {line}",
    addedBeforeAt: "text box {box}, new line before line {line}",
    addedAfterAt: "text box {box}, new line after line {line}",
    moveAt: "slide {n}, {from} → {to}",
    newSlideAt: "new slide in {group}",
    fileNameAt: "its name",
    libraryAt: "its library",
    // A line as it is and as it would read.
    lineChanged: "{before} → {after}",
    lineRemoved: "line removed",
    addedBefore: "Added before {beside}: {after}",
    addedAfter: "Added after {beside}: {after}",
    emptyLine: "an empty line",
    styling: "Styling: {list}.",
    stylingMoves: "{attribute} on {before} → on {after}",
    stylingGoes: "{attribute} on {before} goes with the line",
    stylingAdded: "{attribute} on {after}",
    stylingBeside: "{attribute} on the whole line, taken from the line beside it",
    noneOfIt: "none of it",
    cutBack: "formatting that ran past the end of the text box is cut back to its end, which changes nothing visible",
    // A slide's lines, joined by the line mark, or none.
    noText: "no text",
    // Where a slide is or goes.
    lastSlideOf: "group {group}, its last slide",
    beforeSlide: "group {group}, before slide {n}",
    rightAfter: "group {group}, right after slide {n}",
    atEnd: "group {group}, at its end, after any slide an earlier change here puts there",
    atEndEmpty: "group {group}, at its end; it holds no slides now",
    // Each structural change as it is and as it would be.
    macroAdded: "Macro added: {name}, last on the slide and switched on, with any delay or label it has on slide {n}.",
    macroCollection: "The slide records it in collection {name}.",
    macroRemoved: "Macro taken off: {name}, its action removed from the slide; the slide's other actions stay as they are.",
    slideMoved: "Slide moved: {from} → {to}. Its text, macros and everything else on it go with it.",
    slideCopied:
      "Slide copied: a new slide in {to}, the same as slide {n} as it will read once any other change to it that is ticked here is made, with uuids of its own. Slide {n} stays where it is.",
    slideAdded:
      "Slide added: a new slide in {to}, reading {lines}. It is made from slide {n}, as that slide will read once any other change to it ticked here is made: its look, its macros and any other text box as they are, with uuids of its own, and {box}. Slide {n} stays as it is.",
    boxSame: "the first of its text boxes holding words already reading these",
    boxAdds: "the first of its text boxes holding words keeping its lines, with {lines} added",
    boxReplaces: "the first of its text boxes holding words given these instead of {lines}",
    slideRemoved: "Slide removed from group {group}: {lines}.",
    slideTriggers: "It triggers {macros}, which go with it.",
    groupDroppedEmpty: "Group dropped: {name}, which holds no slides.",
    groupDropped: [
      "Group dropped: {name}, once {slides} is moved or removed by the other changes here.",
      "Group dropped: {name}, once {slides} are moved or removed by the other changes here.",
    ],
    arrangement: [
      "Taken out of arrangement {name} too, where it is {n} time (place {places}).",
      "Taken out of arrangement {name} too, where it is {n} times (place {places}).",
    ],
    macroSwapped: "Macro swapped: {before} → {after}.",
    collectionChanged: "The slide records it in collection {after} instead of {before}.",
    actionRenamed: "Its action is renamed to match: {before} → {after}.",
    groupKept: "Group {name}, its name kept.",
    groupRenamed: "Group renamed: {before} → {after}.",
    colour: "Colour: {before} → {after}, {source}.",
    colourSameToEye: "Colour: {before} → {after}, {source} (the same to the eye, set exactly).",
    asRevision: "as the revision has it",
    asConfigured: "as the configured group has it",
    untiedRestored: "No longer tied to configured group {was}, as the revision has it.",
    untied: "No longer tied to configured group {was}, which it would no longer be.",
    retied: "Tied to configured group {will} instead of {was}.",
    retiedRestored: "Tied to configured group {will} instead of {was}, as the revision has it.",
    arrangementsKeep: "Every arrangement keeps it where it was.",
    // A presentation renamed.
    presentationRenamed: "Renamed: {before} → {after}.",
    // A presentation moved into another library.
    // Under the presentation's own name, which says which: never said again here.
    presentationMoved: "Moved: library {before} → {after}.",
    exceptionsLeft:
      "The team's rules have an exception naming it in {library} ({rules}), which will no longer match it.",
    exceptionsThere: "The team's rules have an exception naming it in {library} ({rules}), which will match it there.",
    // A marked copy's duplicate set, each copy against the one kept (`marked-set-words.ts`).
    markedSet: {
      copy: "{name} in {library}",
      keptSummary: "The copy kept is {copy}; against it, this one is {difference}.",
      kept: "kept, not renamed",
      identical: "the same in text, groups and macros (fonts and backgrounds not compared)",
      sameWords: "the same words, differing in {what}",
      reordered: "{percent} alike: the same groups, in another order",
      variant: "{percent} alike",
      percent: "{n}%",
      onlyHere: "only here: {groups}",
      missing: "missing: {groups}",
      reworded: "reworded: {groups}",
      order: "groups in another order",
      copyLine: "{copy}: {difference}.",
      thisOne: "{copy}, this one: {difference}.",
      ownChange: "{copy}: {difference}; renamed by its own change.",
      inPlaylist: "{copy}: {difference}; won't be renamed: used in playlist {playlists}.",
      inPlaylists: "{copy}: {difference}; won't be renamed: used in playlists {playlists}.",
      alreadyMarked: "{copy}: {difference}; already carries the mark, so not renamed again.",
      alreadyMarkedPlayed:
        "{copy}: {difference}; already carries the mark, so not renamed again, but a playlist uses it ({playlists}): don't delete it until it doesn't.",
      linesOnlyHere: "Lines only in this copy: {lines}.",
      layout: {
        spelling: "spelling or punctuation",
        lineBreaks: "line breaks",
        slides: "slide breaks",
        groupBreaks: "which slides each group holds",
        groupNames: "group names",
        macros: "macros",
      },
    },
    exceptionsName:
      "The team's rules have an exception naming it by the name it has now ({rules}), which will no longer match it.",
    themeStyle: "the style {style} of theme {theme}",
    slideStyle: "the look of {style}",
    // A restyle in a line, and the rest behind it, for whoever opens it.
    slideRestyled: "Slide given {style}.",
    restyleReplaces:
      "Every element on it is replaced by the style's, with uuids of its own, and its words, {lines}, go into the style's text boxes, each box taking words keeping the uuid of the box that held them.",
    restyleGuides: "The style's guides come with it, as the theme's; the slide's own stay.",
    lookChanged: "{property}: {was} → {now}",
    // A value of the look that is a code, said in words: an enum's value, a flag, a oneof's choice.
    lookValues: {
      INFO_IS_TEMPLATE_ELEMENT: "a theme's element",
      INFO_IS_TEXT_ELEMENT: "text",
      INFO_IS_TEXT_TICKER: "text ticker",
      TEXT_REVEAL_TYPE_NONE: "all at once",
      TEXT_REVEAL_TYPE_BULLET: "line by line",
      TEXT_REVEAL_TYPE_UNDERLINE: "by underline",
      text_line_mask: "line mask",
      text_solid_fill: "a colour",
      text_gradient_fill: "a gradient",
      cut_out_fill: "cut out",
      media_fill: "media",
      background_effect: "a background effect",
      CAPITALIZATION_NONE: "as typed",
      CAPITALIZATION_ALL_CAPS: "all capitals",
      CAPITALIZATION_SMALL_CAPS: "small capitals",
      CAPITALIZATION_TITLE_CASE: "title case",
      CAPITALIZATION_START_CASE: "a capital to every word",
      LIGATURE_STYLE_DEFAULT: "as the font has them",
      LIGATURE_STYLE_NONE: "none",
      STYLE_DROP: "drop shadow",
      VERTICAL_ALIGNMENT_TOP: "top",
      VERTICAL_ALIGNMENT_MIDDLE: "middle",
      VERTICAL_ALIGNMENT_BOTTOM: "bottom",
      SCALE_BEHAVIOR_NONE: "off",
      SCALE_BEHAVIOR_ADJUST_CONTAINER_HEIGHT: "the box grows to fit",
      SCALE_BEHAVIOR_SCALE_FONT_DOWN: "the text shrinks to fit",
      SCALE_BEHAVIOR_SCALE_FONT_UP: "the text grows to fit",
      SCALE_BEHAVIOR_SCALE_FONT_UP_DOWN: "the text shrinks or grows to fit",
      TRANSFORM_NONE: "as typed",
      TRANSFORM_SINGLE_LINE: "all on one line",
      TRANSFORM_ONE_WORD_PER_LINE: "one word per line",
      TRANSFORM_ONE_CHARACTER_PER_LINE: "one character per line",
      TRANSFORM_REPLACE_LINE_RETURNS: "line breaks replaced",
      NOTATION_CHORDS: "chord names",
      NOTATION_NUMBERS: "numbers",
      NOTATION_NUMERALS: "Roman numerals",
      NOTATION_DO_RE_MI: "do, re, mi",
      plain_text: "plain text",
      FLIP_MODE_NONE: "not flipped",
      FLIP_MODE_VERTICAL: "flipped vertically",
      FLIP_MODE_HORIZONTAL: "flipped horizontally",
      FLIP_MODE_BOTH: "flipped both ways",
    },
    // An element of an order that has no name, said by its kind.
    textBox: "(text box {n})",
    otherElement: "(other element {n})",
    // Said before anything is written.
    quitFirst: "Quit ProPresenter first, otherwise nothing will be updated.",
    closeFirst: "If one of these is open in ProPresenter, close it first, otherwise its copy may be saved over these changes.",
    quitBeforePathChange:
      "Quit ProPresenter first, otherwise it may save a renamed or moved presentation again as a new one, or leave it open where it can't be edited.",
    // What a write goes into, said before it: a ProPresenter 22 workspace by its name, a folder of .pro files by its folder.
    writingTo: "Updating {name} ({kind})",
    // In a confirmation, over the folder's path on a line of its own.
    writingToFolder: "Updating a folder of .pro files:",
    cloudWorkspace: "Cloud workspace",
    localWorkspace: "local workspace",
    proFolder: "folder of .pro files",
    // How many, on the review page and in the confirmations.
    changes: ["{n} change", "{n} changes"],
    presentations: ["{n} presentation", "{n} presentations"],
    changesIn: "{changes} in {presentations}",
    chosenChanges: ["{chosen} of {n} change", "{chosen} of {n} changes"],
    chosenPresentations: ["{chosen} of {n} presentation", "{chosen} of {n} presentations"],
    // The confirmation form.
    untick: "Untick anything you don't want changed.",
    backedUp: "A backup is made before anything changes.",
    // Asked once more before a review is applied, where the client can ask.
    writeChosen: "{what}{libraries}: {names}",
    writeChosenSome: "{what}{libraries}, including {first} and {last}",
    inLibraries: " in {libraries}",
    writtenBefore: [
      "{n} change of this review was written by an earlier run, and is not written again.",
      "{n} changes of this review were written by an earlier run, and are not written again.",
    ],
    around: [
      "Under each change are the slides around it as they read now, {n} either side, to read it by.",
      "Under each change are the slides around it as they read now, {n} either side, to read it by.",
    ],
    aroundNone: "Under each change is its slide as it reads now, to read it by.",
    marks: "Marks:",
    markLine: "⏎ between lines",
    markBox: "‖ between text boxes",
    markBlank: "∅ a blank line or a slide with no text",
    markChanged: "⟦n: …⟧ the line edited in change n",
    markAdded: "⟦n: added⟧ a line added in change n",
    markHead: "⟦n: …⟧ on a group or macro, the one renamed, swapped or taken off in change n",
    markMacroAdded: "⟦n: + …⟧ a macro added in change n",
    markNote: "⟦n: …⟧ after a slide's heading, what change n does to that slide or puts beside it",
    markHolds: "> a slide holding a change",
    markDiff: "[-…-] what a change takes out of a line, {+…+} what it puts in",
    markSpace: "· a space that matters",
    span: "Slide {n}",
    spans: "Slides {from}–{to}",
    shownUnder: "{span}: shown under change {n}.",
    added: "added",
    moves: "moves to {group}",
    copied: "copied",
    removed: "removed",
    itsGroupDropped: "its group dropped",
    landsBefore: "{what} goes before this",
    landsAfter: "{what} goes right after this",
    landsEnd: "{what} goes at the end of {group}",
    movedHere: "slide {n}",
    copyHere: "a copy of slide {n}",
    newHere: "a new slide: {lines}",
    restyled: "given {style}",
  },

  // A change to ProPresenter's presentation playlists, as a person is shown it (`playlistSaid()`).
  playlistChange: {
    playlistChanges: ["{n} change to the playlists", "{n} changes to the playlists"],
    // How many of the review's playlist changes are chosen, counted even when none is.
    chosenPlaylistChanges: ["{chosen} of {n} change to the playlists", "{chosen} of {n} changes to the playlists"],
    // The review page's buttons for every playlist change at once.
    selectAll: "Select every change to the playlists",
    deselectAll: "Deselect every change to the playlists",
    withPlaylists: "{changes}, and {playlists}",
    // The review's confirmation when only the playlists are written: no presentation to name.
    created: "new playlist {name}",
    createdTop: "new playlist {name} at the top level",
    renamed: "renamed {name}",
    added: "{entry} added",
    // A song's entry: the song by its library and name, and the arrangement it plays.
    addedSong: "{entry} added: the song {song}, playing {arrangement}",
    songIn: "{name} from library {library}",
    // A header copied from one the playlists hold, with what it takes from it; {look} is said by `look`.
    addedHeader: "header {entry} added, a copy of the header {template}: {look}",
    addedHeaderNew: "header {entry} added: {look}",
    look: "{colour}, {actions}",
    colour: "colour {colour}",
    colourOpacity: "colour {colour} at {opacity}% opacity",
    actions: ["its action: {kinds}", "its {n} actions: {kinds}"],
    noActions: "no action",
    // An action's kind, by the field ProPresenter keeps it in; one not listed is said as that field's name.
    unknownAction: "an action of another kind",
    // Each kind an action can be, by its field in ProPresenter's schema (`ActionTypeData`).
    actionKinds: {
      collection_element: "a collection item",
      playlist_item: "a playlist item",
      blend_mode: "a blend mode",
      transition: "a transition",
      media: "a media cue",
      double_item: "a value",
      effects: "effects",
      slide: "a slide",
      background: "a background",
      timer: "a timer",
      clear: "a clear",
      stage: "a stage layout",
      prop: "a prop",
      mask: "a mask",
      message: "a message",
      communication: "a communication",
      multi_screen: "a multi-screen setting",
      presentation_document: "a presentation",
      external_presentation: "an external presentation",
      audience_look: "a look",
      audio_input: "an audio input",
      slide_destination: "a slide destination",
      macro: "a macro",
      clear_group: "a clear group",
      transport_control: "a transport control",
      capture: "a capture",
    },
    removed: "{entry} removed",
    movedWithin: "{entry} moved",
    movedTo: "{entry} moved to playlist {to}",
    // In a playlist too long to be shown whole, where entries around two places can read the same: the entry it goes before, by its place as read, or the end.
    // Never a place counted after the plan's other changes, which is another once one of them is left unticked.
    movedBefore: "{entry} moved before {next}",
    movedToEnd: "{entry} moved to the end",
    movedToBefore: "{entry} moved to playlist {to}, before {next}",
    movedToEndOf: "{entry} moved to the end of playlist {to}",
    addedBefore: "{entry} (before {next}, entry {place})",
    addedAtEnd: "{entry} (at the end)",
    arrangement: "{entry}, arrangement {was} → {becomes}",
    ownArrangement: "the song's own arrangement",
    // The same, where "arrangement" is said before it.
    own: "the song's own",
    // An entry's arrangement whose uuid names none of the song's: ProPresenter 22 keeps only the uuid, and the song has none of it now.
    unknownArrangement: "{uuid} (which the song no longer has)",
    // An entry already in a playlist, with its place there, from 1: two entries can have one name.
    placed: "{entry} (entry {place})",
    pointed: "missing entry {entry} pointed at the song {song}, playing {arrangement}",
    // An entry following its song to the path a rename or move of the same plan gives it.
    followed: "{entry} now plays {song} instead of {was}",
    followedNamed: "{entry} now plays {song} instead of {was}, and is renamed {named}",
    // Under a rename's or a move's own tick box, which says the song as it was and as it will be: the entries that follow it, by playlist.
    followedIn: ["Updated in playlist {playlists}.", "Updated in playlists {playlists}."],
    followedInNamed: ["Updated in playlist {playlists}, name included.", "Updated in playlists {playlists}, names included."],
    followedAt: ["{where} (entry {places})", "{where} (entries {places})"],
    followedOwnName: "{place}, named {entry}",
    // On the review page, above the entry as it is and as it would be, side by side: the song's library and name, and the entry's own name where it changes.
    followedShort: "{entry} follows its song",
    followedShortNamed: "{entry} follows its song, and is renamed {named}",
    followColumns: { library: "Library", name: "Song", entry: "Entry" },
    asIs: "Before: {list}.",
    wouldBe: "After: {list}.",
    otherAsIs: "{where} before: {list}.",
    otherWouldBe: "{where} after: {list}.",
    empty: "empty",
    // In those lists, what the entry changed plays, beside its name, and the entries left out of a long one.
    noted: "{entry} ({note})",
    placedNote: "entry {place}",
    missing: "missing",
    leftOut: ["… ({n} more)", "… ({n} more)"],
    unnamed: "(no name)",
    // Where a change is, for its tick box's title.
    at: "Playlist {where}",
    atFolder: "Folder {where}",
    atTop: "Playlists",
    quitFirst:
      "Quit ProPresenter first, otherwise nothing will be updated. Keep it closed until this is done: it saves its own playlists over these changes when it quits.",
    // Where a song is renamed or moved with the entries that follow it: neither is written without the other.
    quitFirstFollowed:
      "Quit ProPresenter first, otherwise the playlists won't be updated, and the presentations they play won't be renamed or moved. Keep it closed until this is done: it saves its own playlists over these changes when it quits.",
    // Where presentations change too: they are written though ProPresenter runs, and only the playlists refused.
    quitFirstBoth:
      "Quit ProPresenter first, otherwise the playlists won't be updated. Keep it closed until this is done: it saves its own playlists over these changes when it quits.",
    // A ProPresenter Cloud workspace's warning, after `cloudIntro`, for a plan that changes its playlists, alone or with its songs (`cloudWriteBoth`, said once for both).
    cloudWrite:
      "Before writing, Presenter Garage checks that ProPresenter has sent this workspace's playlists to Cloud, but it cannot see playlist changes made on another computer that have not reached this one. If anyone may be changing these playlists elsewhere, open ProPresenter here and let it sync this workspace first.",
    cloudWriteBoth:
      "If the same text box was changed on another computer and that change has not synced here yet, only one of the two changes survives the next sync: one side's whole text box replaces the other's, and the other change is lost without a word from ProPresenter. The one made later does not necessarily survive. Before writing, Presenter Garage checks that ProPresenter has sent this workspace's playlists to Cloud, but it cannot see playlist changes made on another computer that have not reached this one. If anyone may be editing these songs or playlists elsewhere, open ProPresenter here and let it sync this workspace first.",
    // Why a playlist change could not be planned.
    refusals: {
      noPlaylist: "no playlist or folder has that uuid or path; read_playlists lists them",
      twoPlaylists: "two playlists or folders have that path; name it by its uuid from read_playlists",
      notAFolder: "a playlist can be made only in a folder, or at the top level",
      notAPlaylist: "that is a folder, which holds playlists, not entries",
      linked: "that playlist is linked to a Planning Center plan or a smart folder, which keeps its entries itself",
      nameTaken: "another playlist or folder there already has that name",
      badName: "a name must be some text, on one line",
      unchanged: "that changes nothing",
      noEntry: "that playlist has no entry at that place; places count from 0",
      entryChanged: "the entry at that place has another name: read the playlist again",
      notASong: "that entry plays no song",
      notAMedia: "that is no media entry of the media bin",
      notMissing: "that entry's song is not missing",
      noArrangement: "the song has no arrangement of that name",
      ambiguousArrangement:
        "the song has several arrangements of that name, written differently (case or accents) or twice alike, so which was meant cannot be told: give the name as the song writes it, or rename one in ProPresenter",
      noLocation: "where ProPresenter's own folder is could not be worked out, so a song's entry would point nowhere",
      twice: "another change in the same plan already changes that entry, or puts one before it",
      createdHere: "that playlist is made by this plan, and has no entries yet",
      notFollowed: "that entry names its song in a way that cannot be followed to its new path: point it at the song in ProPresenter first",
    },
  },

  rules: {
    tier: "tier {n}",
    excepted: "excepted",
    exceptedBecause: "excepted: {reason}",
    separator: "; ",
    marker: "Line marker {marker}",
    repeatMarker: ["Repeat marker {marker}: sung {n} time", "Repeat marker {marker}: sung {n} times"],
    groupName: "Group {group} is not in the group list",
    groupNameSpacing: "Group {group} differs from the listed {listed} only in its spaces",
    groupAfter: "{group} straight after {after}",
    firstGroup: "Starts on {actual}, not {expected}",
    firstGroupUnnamed: "Starts on a slide in no group, not {expected}",
    lastGroup: "Ends on {actual}, not {expected}",
    lastGroupUnnamed: "Ends on a slide in no group, not {expected}",
    repeatedGroup: "{group} reads differently from where it first appears, on slide {slide}",
    macrosMissing: "Missing {macros}",
    macrosExtra: "Not expected here: {macros}",
    macrosNone: "No macro",
    macrosTooFew: ["Needs at least {n} macro", "Needs at least {n} macros"],
    macrosTooMany: ["Takes at most {n} macro", "Takes at most {n} macros"],
    macrosDisabled: "switched off: {macros}",
    macroAlone: "{macro} together with {others}",
    slideStyle: "Not the look of the style {style}: {differences}",
    slideStyleBoxFont: "The text box's own font is not the style {style}'s, though its text is set as the style's, on {slides}",
    slideStyleOn: "{property} on {slides}",
    slides: ["slide {list}", "slides {list}"],
    lookProperties: {
      textBoxes: "how many text boxes",
      otherElements: "how many other elements",
      elementOrder: "which element lies above which",
      buildOrder: "the order the elements build in",
      boxFont: "the text box's own font",
      rtfFonts: "the text's font",
      rtfSizes: "the text's size",
      rtfColours: "the text's colour",
      rtfCaps: "capitals",
      rtfAlignment: "alignment",
      rtfOther: "other text formatting",
      buildIn: "how it builds in",
      buildOut: "how it builds out",
      info: "what kind of element it is",
      revealType: "how its text is revealed",
      dataLinks: "linked data",
      childBuilds: "how its parts build",
      revealFrom: "where its reveal starts",
      textScroller: "text scrolling",
      mask: "kind of mask",
      bounds: "position and size",
      rotation: "rotation",
      opacity: "opacity",
      locked: "locked",
      aspectLocked: "proportions locked",
      path: "shape",
      fill: "fill",
      stroke: "outline",
      shadow: "shadow",
      feather: "feather",
      textFillKind: "kind of text fill",
      capitalization: "capitalization",
      underline: "underline",
      underlineColour: "underline colour",
      paragraphStyle: "paragraph settings (alignment, line spacing)",
      kerning: "kerning",
      superscript: "superscript",
      strikethrough: "strikethrough",
      strikethroughColour: "strikethrough colour",
      textStrokeWidth: "text outline width",
      textStroke: "text outline colour",
      textHighlight: "text highlight colour",
      ligatures: "ligatures",
      textFill: "text colour",
      textGradient: "text gradient",
      textCutOut: "text cut out",
      textMedia: "media in the text",
      textEffect: "background effect in the text",
      textShadowKind: "kind of text shadow",
      textShadowAngle: "text shadow angle",
      textShadowOffset: "text shadow distance",
      textShadowRadius: "text shadow blur",
      textShadowColour: "text shadow colour",
      textShadowOpacity: "text shadow opacity",
      textShadowOn: "text shadow switched on",
      verticalAlignment: "vertical alignment",
      scaleBehavior: "shrink to fit",
      marginLeft: "left margin",
      marginRight: "right margin",
      marginTop: "top margin",
      marginBottom: "bottom margin",
      superscriptStandard: "standard superscript",
      transform: "how its text is split into lines",
      transformDelimiter: "what stands in for a line break",
      chordsShown: "chords shown",
      chordNotation: "chord notation",
      chordColour: "chord colour",
      alternateTexts: "alternate texts",
      alternateTextKind: "kind of alternate text",
      alternateTextKey: "alternate text's key",
      alternateText: "alternate text",
      flip: "flip",
      hidden: "hidden",
      lineMask: "line mask",
      background: "background",
      slideSize: "slide size",
    },
  },

  // A run stopped between renaming or moving songs and writing the playlist entries following them (#189): the person
  // chooses, song by song, to finish it or put the song back, in the confirmation form and on the review page.
  recovery: {
    title: "A run stopped half done",
    stopped: [
      "A run stopped after renaming or moving {n} song, before updating the playlists.",
      "A run stopped after renaming or moving {n} songs, before updating the playlists.",
    ],
    stoppedWhy: [
      "Its playlist entries still point to where it was, so they play nothing.",
      "Their playlist entries still point to where each was, so they play nothing.",
    ],
    choose: "Choose for each song:",
    finishIs: "Finish: update its playlist entries so they follow it.",
    putBackIs: "Put back: move it back where it was, and leave the playlists as they are.",
    finish: "Finish",
    putBack: "Put back",
    // Under a song's path as it is, only what it becomes.
    renamedTo: "Renamed to {after}.",
    movedTo: "Moved to library {after}.",
    // Before the entries finishing updates, each said as a rename's are (`followedIn()`).
    writes: "If you finish it:",
    notApplied: "Nothing else is updated now: apply the other changes again afterwards.",
    closeFirst: "Quit ProPresenter first, otherwise nothing will be updated.",
    others: [
      "{n} other change of that run to the playlists was never made: plan it again.",
      "{n} other changes of that run to the playlists were never made: plan them again.",
    ],
    // The disk no longer matching the run's record: neither choice is offered. Each file on a line of its own after it.
    mismatch: "A run stopped half done, and can no longer be finished or put back here: these files have changed since it stopped.",
    backupIn: "Its backups are in:",
    seen: "Accept to stop being told of it. Nothing is updated.",
    both: "{path} (at its old path and its new one)",
    changed: "{path} (changed)",
    gone: "{path} (gone)",
    choiceNeeded: "Choose for every song: nothing is updated until each has a choice.",
    // The desktop app, which offers the run above the presentations.
    inProgress: "A rename or move is under way in another Presenter Garage window or process. Its songs and playlists are left as they are until it finishes.",
    recover: "Finish or put back as chosen",
    recovered: "The run is recovered as you chose.",
    notRecovered: "Not all of the run could be recovered: each file says why.",
    dismissIs: "Nothing in the folder is changed by stopping showing this.",
    dismiss: "Stop showing this",
  },

  units: {
    bytes: "{n} B",
    kilobytes: "{n} KB",
    megabytes: "{n} MB",
  },

  kinds: {
    video: "video",
    image: "image",
    audio: "audio",
    live_video: "live video",
    other: "other",
  },
};

/**
 * The shape every locale must satisfy. Intentionally *not* `as const`: literal
 * types here would mean French could only repeat the English wording.
 */
export type Dictionary = typeof en;
