import { vi } from "vitest";

/**
 * Every test's journals (#189) recorded in a folder of its own run, never
 * this computer's app data: a test whose run is left half done, or whose
 * playlists are not flushed, leaves its journal open, and its record would
 * otherwise stay in the person's own `Journals` folder. A test that names
 * its own folder keeps it.
 */
vi.mock("../journal", async (original) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-test-journals-"));
  return { ...(await original<typeof import("../journal")>()), defaultJournalsDir: () => dir };
});
