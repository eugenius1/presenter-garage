import type { AnyOperation } from "./operation";
import { findWorkspaces, openApp, readWorkspace, switchWorkspace } from "./workspace-ops";
import {
  checkMediaBinOp,
  listLibrariesOp,
  listPresentationsOp,
  listThemesOp,
  readConfigurationOp,
  readPlaylistsOp,
  readPresentationOp,
} from "./read-ops";
import { checkPresentationsOp, readRulesOp, saveRulesOp } from "./rules-ops";
import { applyEdits, planEdits, planRevertOp, planSyncOp } from "./plan-ops";
import { openReview, readReviewOp } from "./review-ops";
import { compareWorkspaces, exportWorkspace, findDuplicates } from "./out-ops";

export * from "./operation";

/**
 * Every operation Presenter Garage offers, once, in the order a surface
 * lists them: the MCP server's tools (`packages/mcp/src/tools.ts`), the
 * command line's commands. What each takes, touches and answers is said
 * here and nowhere else; a surface adds only what is its own -- how it asks
 * its person, shows them a page, or pages a long answer.
 */
export const CATALOGUE: readonly AnyOperation[] = [
  readWorkspace,
  switchWorkspace,
  findWorkspaces,
  listPresentationsOp,
  listLibrariesOp,
  readPresentationOp,
  readConfigurationOp,
  listThemesOp,
  readPlaylistsOp,
  checkMediaBinOp,
  checkPresentationsOp,
  readRulesOp,
  saveRulesOp,
  planEdits,
  planRevertOp,
  planSyncOp,
  openReview,
  readReviewOp,
  applyEdits,
  exportWorkspace,
  compareWorkspaces,
  findDuplicates,
  openApp,
];

/**
 * Whether an operation may write into a workspace: it plans or applies edits
 * to one, or is part of editing it. Not offered where no workspace may be
 * written; every other operation writes, if at all, only outside every
 * workspace, and is.
 */
export const writesWorkspace = (operation: AnyOperation) =>
  operation.touches === "plans" || operation.touches === "applies" || operation.editing === true;
