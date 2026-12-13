# Your team's rules

Write your team's rules for slides in a `RULES.md`, in your own words and
your own language: no repeat markers, which macros go on the first slide, a
blank group at the end, whatever your team keeps to. An assistant reads it and
compiles it into `rules.json` beside it, which the checks run; it shows you
the rules it compiled before saving them, and the tools say when `RULES.md`
has changed since. [RULES.md](RULES.md) here is a sample to start from, and [rules.json](rules.json) the rules compiled from it.

Keep the two files in `Documents/PresenterGarage`, the rules folder (the
Claude Desktop extension's "Rules folder" setting, or the MCP server's and
the command line's `--rules-dir`, names another), or in the folder you run
the assistant or the command from, never inside a ProPresenter workspace
folder. Through the MCP
server, the assistant finds them there (`read_rules`, `save_rules`,
`check_presentations`), and says where it looked when it finds none. On the
command line:

```bash
pgarage rules --rules-dir path/to/rules-folder
pgarage check haut=active --rules-dir path/to/rules-folder
```

`rules` lists the rules and says whether `RULES.md` has changed since they
were compiled. `check` lists every rule break, in English or French
(`--lang fr`), and with `--out` writes each with two slides either side;
`--rules file.json` tries rules before they are saved. `compare` and
`duplicates` take `--rules-dir` too. In the app, load a
`rules.json` in the Presentations tool to see its findings beside the text
checks. Rules a person has made an exception for are listed but not counted.

## A theme's look

A rule can say which theme style every slide should look like
(`slide-style`): "every slide but the title slide with the Bienvenue macro
has the look of the style *Heavy Zoom* of the theme *Louanges*". It names
the theme and the style as ProPresenter lists them; a name two styles share
is refused rather than guessed at, and so is one there is none of, since a
rule with nothing to compare with would read as every slide having the look.
A comparison of two workspaces leaves the rule out of one that lacks the
theme, and says so, rather than refuse to compare, and asks nothing of that
workspace's macros on the rule's behalf; neither workspace is ranked by it.
A song breaks the rule once, however many of its slides differ, and a
comparison counts that break in every group with a slide that differs.

Each slide is compared with the style the way ProPresenter applies one: its
text boxes and other elements, which lies above which, the order they build in, each one's position and size, rotation,
opacity, fill, outline, shadow and text settings, and what its text is set
in (font, size, colour, capitals, alignment and the rest), the words
themselves aside. What the text is set in is read as it is in effect on the
text shown, line by line in order, so bold switched off before any text, or
written after the last word, is no bold, and bold on the first line of three
is not bold on the first two; a character written as a control word (an em
dash, a bullet, curly quotes) is text, not formatting. Text a shape carries
of its own, which applying a style copies as it is, is compared too, and so
is how each element scrolls, reveals and builds. A song is reported once, listing what differs on which
slides. A text box whose own font differs from the style's while its text is
set exactly as the style's is a tier-3 note of its own: the slide looks the
same, and the box's font only matters for text typed into it later. The
same font named two ways ("CMG Sans" with face ExtraBold, or
"CMGSans-ExtraBold") is no difference at all.

The MCP server and the command line read the workspace's themes and run
these rules. The app does not read themes, and says which rules it left out.
