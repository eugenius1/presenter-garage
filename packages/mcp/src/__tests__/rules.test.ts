import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MACROS, syntheticGroupsFile, syntheticMacroSong, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { connect } from "./connect";

/**
 * The team's rules through the server: found where the agent works, read in
 * their own words, compiled by the model, checked and saved, then run.
 */

let tmp: string;
let church: string;
let team: string;

const RULES = {
  version: 1,
  rules: [
    { id: "premiere-diapo", check: "slide-macros", tier: 2, where: "first", allowed: [MACROS.bienvenue.name, MACROS.louange.name], min: 1 },
    { id: "louange-ailleurs", check: "slide-macros", tier: 3, where: "rest", required: [MACROS.louange.name], max: 1 },
    { id: "groupes", check: "group-names", tier: 2 },
  ],
  exceptions: [{ rule: "groupes", value: "Chorus", reason: "kept on purpose" }],
};

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-rules-")));
  church = path.join(tmp, "Church");
  fs.mkdirSync(path.join(church, "Libraries", "Chants"), { recursive: true });
  fs.mkdirSync(path.join(church, "Configuration"));
  fs.writeFileSync(path.join(church, "Libraries", "Chants", "Macro Song.pro"), syntheticMacroSong());
  fs.writeFileSync(path.join(church, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(church, "Configuration", "Macros"), syntheticMacrosFile());
  team = path.join(tmp, "team");
  fs.mkdirSync(team);
  fs.writeFileSync(path.join(team, "RULES.md"), "# Nos règles\n\nLouange sur chaque diapositive.\n");
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("the team's rules", () => {
  it("are pointed out in the instructions, read in the team's words, compiled, saved and run", async () => {
    const { client, call } = await connect(church, { rulesDirs: [team], rules: { markdown: path.join(team, "RULES.md") } });
    expect(client.getInstructions()).toContain(`The team's rules are in ${path.join(team, "RULES.md")}: read them with read_rules`);
    expect(client.getInstructions()).toContain("It has not been compiled yet");

    const read = (await call("read_rules")).json();
    expect(read.markdown.text).toContain("Louange sur chaque diapositive");
    expect(read.json).toBeUndefined();
    expect(Object.keys(read.checks)).toContain("slide-macros");

    // A macro ProPresenter does not have is refused, and nothing is written.
    const wrong = { version: 1, rules: [{ id: "x", check: "macro-alone", tier: 2, macro: "Louanges" }], exceptions: [] };
    const compiledFrom = read.markdown.sha256;
    const refused = await call("save_rules", { rules: wrong, compiledFrom });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Louanges");
    expect(fs.existsSync(path.join(team, "rules.json"))).toBe(false);

    const saved = (await call("save_rules", { rules: RULES, compiledFrom })).json();
    expect(saved).toEqual({ path: path.join(team, "rules.json"), rules: 3, exceptions: 1 });
    expect((await call("read_rules")).json()).toMatchObject({ stale: false, json: { path: path.join(team, "rules.json") } });

    const check = (await call("check_presentations", { lang: "fr" })).json();
    expect(check.rules).toMatchObject({ json: path.join(team, "rules.json") });
    expect(check.rules).not.toHaveProperty("stale");
    expect(check.rules).not.toHaveProperty("defaulted");
    expect(check.notes).toBeUndefined();
    // "Empty" and "Punctuation" carry no macro; the excepted group is counted apart.
    // A rule whose only finding is excepted is still named, for that finding's tier.
    expect(check.totals).toEqual({ "louange-ailleurs": { tier: 3, breaks: 2 }, groupes: { tier: 2, breaks: 0 } });
    expect(check.excepted).toBe(1);
    const [song] = check.files;
    expect(song.findings.find((f: { rule: string }) => f.rule === "louange-ailleurs").message).toBe("Aucune macro ; Il manque « Louange »");
    await client.close();
  });

  it("can be tried inline before they are saved", async () => {
    const { client, call } = await connect(church, { rulesDirs: [team] });
    const check = (await call("check_presentations", { rules: { version: 1, rules: [{ id: "ends", check: "last-group", tier: 2, group: "Pause" }], exceptions: [] } })).json();
    expect(check.rules).toMatchObject({ inline: true });
    expect(check.totals).toEqual({ ends: { tier: 2, breaks: 1 } });
    const bad = await call("check_presentations", { rules: { version: 1, rules: [{ id: "ends", check: "last-group", tier: 2 }] } });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("last-group needs group");
    await client.close();
  });

  it("are still read, with what is wrong, when rules.json is not valid", async () => {
    const broken = path.join(tmp, "broken");
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, "RULES.md"), "# Nos règles\n");
    fs.writeFileSync(path.join(broken, "rules.json"), JSON.stringify({ version: 1, rules: [{ id: "a", check: "last-group", tier: 2 }] }));
    const { client, call } = await connect(church, { rulesDirs: [broken] });
    const read = (await call("read_rules")).json();
    expect(read.markdown.text).toContain("Nos règles");
    expect(read.json).toBeUndefined();
    expect(read.problems[0]).toContain("last-group needs group");
    await client.close();
  });

  it("save a rule kept to other libraries whose macro this workspace lacks, and hold it to that macro where it runs", async () => {
    const elsewhere = path.join(tmp, "team-elsewhere");
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.writeFileSync(path.join(elsewhere, "RULES.md"), "# Rules\n");
    const { client, call } = await connect(church, { rulesDirs: [elsewhere] });
    const { sha256 } = (await call("read_rules")).json().markdown;
    const rule = { id: "x", check: "macro-alone", tier: 2, macro: "Only Elsewhere" };

    // Kept to a library of another ProPresenter folder: its macro is that folder's, so this one's list has no say.
    const scoped = { version: 1, rules: [{ ...rule, libraries: ["Elsewhere"] }], exceptions: [] };
    expect((await call("save_rules", { rules: scoped, compiledFrom: sha256 })).json()).toMatchObject({ rules: 1 });
    expect((await call("check_presentations")).json().totals).toEqual({});

    // Kept to a library here, it is saved too, and the check of a song there names the missing macro.
    const here = { version: 1, rules: [{ ...rule, libraries: ["Chants"] }], exceptions: [] };
    expect((await call("save_rules", { rules: here, compiledFrom: sha256 })).isError).toBe(false);
    const checked = await call("check_presentations");
    expect(checked.isError).toBe(true);
    expect(checked.text).toContain("Only Elsewhere");

    // A rule that runs everywhere is still refused before anything is written.
    const everywhere = { version: 1, rules: [rule], exceptions: [] };
    const refused = await call("save_rules", { rules: everywhere, compiledFrom: sha256 });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Only Elsewhere");
    expect(JSON.parse(fs.readFileSync(path.join(elsewhere, "rules.json"), "utf8")).rules[0].libraries).toEqual(["Chants"]);
    await client.close();
  });

  it("ask for a rule's macros only where it runs, and only of the songs checked", async () => {
    const { client, call } = await connect(church, { rulesDirs: [] });
    const rule = { id: "x", check: "macro-alone", tier: 2, macro: "Absent", libraries: ["Elsewhere"] };
    const kept = (await call("check_presentations", { rules: { version: 1, rules: [rule], exceptions: [] } })).json();
    expect(kept.totals).toEqual({});
    const everywhere = await call("check_presentations", { rules: { version: 1, rules: [{ ...rule, libraries: undefined }], exceptions: [] } });
    expect(everywhere.isError).toBe(true);
    expect(everywhere.text).toContain("Absent");
    await client.close();
  });

  it("say where they were looked for when there are none, and are saved into the rules folder, made for them", async () => {
    const folder = path.join(tmp, "PresenterGarage");
    const nowhere = path.join(tmp, "nowhere");
    fs.mkdirSync(nowhere);
    const { client, call } = await connect(church, { backupDir: path.join(tmp, "backups"), rulesDirs: [folder, nowhere], rulesDir: folder });
    expect((await call("read_workspace")).json().rules).toEqual({ searched: [folder, nowhere] });
    const checked = (await call("check_presentations")).json();
    expect(checked.rules).toMatchObject({ defaulted: true, searched: [folder, nowhere] });
    expect(checked.notes.join(" ")).toContain(folder);
    // And with `out`, which writes the findings instead.
    const results = path.join(tmp, "results");
    fs.mkdirSync(results);
    const written = (await call("check_presentations", { out: results })).json();
    expect(written.rules).toMatchObject({ defaulted: true, searched: [folder, nowhere] });
    expect(written.notes.join(" ")).toContain(folder);

    // With no RULES.md, there is nothing for compiledFrom to name.
    expect((await call("save_rules", { rules: RULES, compiledFrom: "0".repeat(64) })).text).toMatch(/No RULES\.md found/);
    expect(fs.existsSync(folder)).toBe(false);
    const saved = (await call("save_rules", { rules: RULES })).json();
    expect(saved).toEqual({ path: path.join(folder, "rules.json"), rules: 3, exceptions: 1 });
    expect((await call("read_workspace")).json().rules).toEqual({ json: path.join(folder, "rules.json") });
    expect((await call("check_presentations")).json().rules).toMatchObject({ json: path.join(folder, "rules.json"), rules: 3 });
    await client.close();
  });

  it("are saved over the rules.json found where there is no RULES.md, never hidden behind a new one", async () => {
    const folder = path.join(tmp, "Empty rules folder");
    const here = path.join(tmp, "Where the server runs");
    fs.mkdirSync(here);
    fs.writeFileSync(path.join(here, "rules.json"), JSON.stringify({ version: 1, rules: [], exceptions: [] }));
    const { client, call } = await connect(church, { backupDir: path.join(tmp, "backups"), rulesDirs: [folder, here], rulesDir: folder });
    expect((await call("read_rules")).json().json.path).toBe(path.join(here, "rules.json"));
    expect((await call("save_rules", { rules: RULES })).json()).toEqual({ path: path.join(here, "rules.json"), rules: 3, exceptions: 1 });
    expect(fs.existsSync(folder)).toBe(false);
    expect((await call("check_presentations")).json().rules).toMatchObject({ json: path.join(here, "rules.json"), rules: 3 });
    await client.close();
  });

  it("say why when a place they are looked for cannot be read, rather than that there are none", async (context) => {
    const locked = path.join(tmp, "Locked rules");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      // Root reads anything, and Windows can take only the write bit away, so there is nothing to see.
      if (process.platform === "win32" || process.getuid?.() === 0) context.skip();
      const { client, call } = await connect(church, { rulesDirs: [locked] });
      const { rules } = (await call("read_workspace")).json();
      expect(rules).toEqual({ searched: [locked], problem: expect.stringContaining(`Could not look for rules at ${locked}`) });
      await client.close();
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it("are never saved into the workspace, though a RULES.md is found there", async () => {
    // The server started in the workspace's own folder, as a client working there starts it.
    const inside = path.join(church, "RULES.md");
    fs.writeFileSync(inside, "# Rules\n");
    try {
      const { client, call } = await connect(church, { workspaceReadOnly: true, rulesDirs: [path.join(tmp, "no rules folder"), church] });
      const { sha256 } = (await call("read_rules")).json().markdown;
      const refused = await call("save_rules", { rules: RULES, compiledFrom: sha256 });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain(`${church} is inside the workspace ${church}, and rules.json is never written into a workspace`);
      expect(fs.existsSync(path.join(church, "rules.json"))).toBe(false);
      await client.close();
    } finally {
      fs.rmSync(inside);
    }
  });

  it("can be saved by a server that never changes the workspace, since the rules folder is outside it", async () => {
    const { client } = await connect(church, { workspaceReadOnly: true, rulesDirs: [team] });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["read_rules", "save_rules"]));
    await client.close();
  });
});
