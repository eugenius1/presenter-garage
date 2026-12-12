/** @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Rule } from "@presenter-garage/core/lib/rules";
import { I18nProvider } from "../../../i18n";
import { TeamRulesControls } from "../TeamRules";
import type { TeamRules } from "../useTeamRules";

/** The rules controls, with rules loaded and nothing else going on. */
function show(rules: Rule[]) {
  const team = {
    rules: { set: { version: 1, rules, exceptions: [] }, source: "rules.json", team: false },
    note: null,
    problems: [],
    loadFile: async () => {},
    loadTeam: async () => {},
    clear: () => {},
  } as unknown as TeamRules;
  render(
    <I18nProvider lang="en">
      <TeamRulesControls rules={team} desktop={false} disabled={false} listProblems={[]} />
    </I18nProvider>
  );
}

const style = (id: string, tier: Rule["tier"]): Rule => ({ id, check: "slide-style", tier, theme: "Louanges", style: "Heavy Zoom" });

describe("the team's rules", () => {
  it("say which theme-style rules the app cannot run, since it reads no themes", () => {
    show([style("louanges", 2), style("old", "off"), { id: "ends", check: "last-group", tier: 2, group: "Pause" }]);
    expect(screen.getByText(/does not read ProPresenter's themes/).textContent).toContain(": louanges.");
  });

  it("say nothing of themes when no rule compares with one", () => {
    show([{ id: "ends", check: "last-group", tier: 2, group: "Pause" }]);
    expect(screen.queryByText(/themes/)).toBeNull();
  });
});
