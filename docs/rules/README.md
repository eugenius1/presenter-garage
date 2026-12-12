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
