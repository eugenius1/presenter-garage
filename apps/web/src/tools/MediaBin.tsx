import { useEffect, useMemo, useState } from "react";
import { Info } from "lucide-react";
import { FileSlot } from "../components/FileSlot";
import { DiffView } from "../components/DiffView";
import { AuditView } from "../components/AuditView";
import { TreeView } from "../components/TreeView";
import { ReorganiseView } from "../components/ReorganiseView";
import { auditMediaBin, type FindingId } from "@presenter-garage/core/lib/audit";
import { diffMediaBins } from "@presenter-garage/core/lib/diff";
import { loadMediaBytes, type LoadedFile } from "@presenter-garage/core/lib/loadFile";
import { forget, keep, KEYS, remember, type RememberedFile } from "../lib/persistence";
import { useI18n } from "../i18n";

type Tab = "diff" | "audit" | "browse" | "reorganise";

/**
 * The Media Bin tool: compare and audit media-bin playlists.
 *
 * Owns its own state. The shell above knows only which tool is showing, so a
 * second tool can arrive without either of them growing a union of the other's
 * concerns.
 */
export function MediaBin() {
  const { t, f } = useI18n();
  const [left, setLeft] = useState<LoadedFile | null>(null);
  const [right, setRight] = useState<LoadedFile | null>(null);
  const [tab, setTab] = useState<Tab>("audit");
  const [auditSide, setAuditSide] = useState<"left" | "right">("left");
  // Set when arriving at the Audit tab from a quick fix, so the finding that
  // fix came from is scrolled to rather than left to be hunted for.
  const [auditFocus, setAuditFocus] = useState<FindingId | null>(null);

  const diff = useMemo(
    () => (left && right ? diffMediaBins(left.mediaBin, right.mediaBin) : null),
    [left, right]
  );

  // Either side will do when only one is loaded: an empty baseline slot is no
  // reason to show nothing at all.
  const inspected = auditSide === "right" ? (right ?? left) : (left ?? right);
  const audit = useMemo(() => (inspected ? auditMediaBin(inspected.mediaBin) : null), [inspected]);

  /**
   * Restore whatever was loaded last time.
   *
   * The bytes are kept rather than a file handle: these arrive through a file
   * input, which hands over a copy with no path back to the original, so there
   * is nothing else to keep. Decoding again on load is cheap -- a few
   * milliseconds for a 400 KB document -- and avoids storing a derived model
   * that would go stale against a schema update.
   */
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [savedLeft, savedRight] = await Promise.all([
        remember<RememberedFile>(KEYS.mediaBinBaseline),
        remember<RememberedFile>(KEYS.mediaBinCompare),
      ]);
      if (cancelled) return;

      const restore = (saved: RememberedFile | null) => {
        if (!saved) return null;
        try {
          return loadMediaBytes(saved.filename, saved.bytes);
        } catch {
          // A file that no longer decodes -- most likely a schema change --
          // should not wedge the tool on every load.
          return null;
        }
      };

      const restoredLeft = restore(savedLeft);
      const restoredRight = restore(savedRight);
      if (restoredLeft) setLeft(restoredLeft);
      if (restoredRight) setRight(restoredRight);
      if (restoredLeft && restoredRight) setTab("diff");
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // The file this tool wants, named so a wrong-kind error can say so.
  const wrongKindHint = t.tools.mediaBin.pickFileHint;

  function loadLeft(file: LoadedFile) {
    setLeft(file);
    setTab(right ? "diff" : "audit");
    void keep(KEYS.mediaBinBaseline, { filename: file.filename, bytes: file.raw });
  }
  function loadRight(file: LoadedFile) {
    setRight(file);
    if (left) setTab("diff");
    void keep(KEYS.mediaBinCompare, { filename: file.filename, bytes: file.raw });
  }
  function clearLeft() {
    setLeft(null);
    setTab("audit");
    void forget(KEYS.mediaBinBaseline);
  }
  function clearRight() {
    setRight(null);
    setTab("audit");
    void forget(KEYS.mediaBinCompare);
  }

  return (
    <>
      <div className="slots">
        <FileSlot
          role={t.tools.mediaBin.baseline}
          hint={t.tools.mediaBin.baselineHint}
          wrongKindHint={wrongKindHint}
          file={left}
          onLoad={loadLeft}
          onClear={clearLeft}
        />
        <FileSlot
          role={t.tools.mediaBin.compare}
          hint={t.tools.mediaBin.compareHint}
          wrongKindHint={wrongKindHint}
          file={right}
          onLoad={loadRight}
          onClear={clearRight}
        />
      </div>

      {!left && !right ? (
        <div className="card info-card">
          <div className="empty-state">
            <p className="info-head">
              <Info className="info-icon" size={17} aria-hidden />
              <strong>{t.tools.mediaBin.startHeading}</strong>
            </p>
            {t.tools.mediaBin.whereIntro}

            {/* The workspace moved in ProPresenter 20, so both locations are
                still in the wild -- one real media bin recorded paths under each. */}
            <dl className="where">
              <dt>{t.tools.mediaBin.whereWindows}</dt>
              <dd className="mono">
                %AppData%\RenewedVision\ProPresenter\LocalWorkspaces\…\Playlists\Media
              </dd>
              <dt>{t.tools.mediaBin.whereMac}</dt>
              <dd className="mono">
                ~/Library/Application Support/RenewedVision/ProPresenter/…/Playlists/Media
              </dd>
              <dt>{t.tools.mediaBin.whereLegacy}</dt>
              <dd className="mono">Documents/ProPresenter/Playlists/Media</dd>
            </dl>
            <p className="why">
              {f(t.tools.mediaBin.whereWorkspaceNote, { placeholder: "…" })}
            </p>

            <p style={{ marginTop: 14 }}>{t.tools.mediaBin.oneOrTwo}</p>
          </div>
        </div>
      ) : (
        <>
          <div className="tabs" role="tablist">
            <button
              className="tab"
              role="tab"
              aria-selected={tab === "diff"}
              disabled={!diff}
              onClick={() => setTab("diff")}
              title={diff ? undefined : t.tools.mediaBin.diffDisabled}
            >
              {t.tools.mediaBin.tabs.diff}
              {diff ? ` (${diff.changes.length})` : ""}
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={tab === "audit"}
              onClick={() => { setAuditFocus(null); setTab("audit"); }}
            >
              {t.tools.mediaBin.tabs.audit}
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={tab === "browse"}
              onClick={() => setTab("browse")}
            >
              {t.tools.mediaBin.tabs.browse}
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={tab === "reorganise"}
              onClick={() => setTab("reorganise")}
            >
              {t.tools.mediaBin.tabs.reorganise}
            </button>
          </div>

          {tab === "diff" && diff && (
            <DiffView diff={diff} baseline={left ?? undefined} compare={right ?? undefined} />
          )}

          {tab === "audit" && audit && inspected && (
            <>
              {left && right && (
                <div className="filters" style={{ marginTop: 0 }}>
                  <button
                    className="pill"
                    aria-pressed={auditSide === "left"}
                    onClick={() => setAuditSide("left")}
                  >
                    {left.filename} {t.tools.mediaBin.baselineSuffix}
                  </button>
                  <button
                    className="pill"
                    aria-pressed={auditSide === "right"}
                    onClick={() => setAuditSide("right")}
                  >
                    {right.filename}
                  </button>
                </div>
              )}
              <AuditView audit={audit} lib={inspected.mediaBin} focus={auditFocus} />
            </>
          )}

          {tab === "browse" && inspected && <TreeView lib={inspected.mediaBin} />}

          {tab === "reorganise" && inspected && (
            <ReorganiseView
              file={inspected}
              onShowInAudit={(finding) => {
                setAuditFocus(finding);
                setTab("audit");
              }}
            />
          )}
        </>
      )}
    </>
  );
}
