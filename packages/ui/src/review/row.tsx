import type { ReactNode } from "react";
import { MAX_NOTE, type Choice } from "@presenter-garage/core/lib/review-data";
import { useI18n } from "../i18n";

/** What a row of the review page is given: its change's number and where it is, the person's choice, and what it does, as `children`. */
export interface RowProps {
  n: number;
  where: string;
  choice: Choice;
  written: boolean;
  needNewPlan: boolean;
  readOnly: boolean;
  disabled: boolean;
  onTick: (ns: readonly number[], ticked: boolean) => void;
  onNote: (n: number, note: string) => void;
  children: ReactNode;
}

/** One change of the review page: its tick box and where it is, what it does, and its note. */
export function Row({ n, where, choice, written, needNewPlan, readOnly, disabled, onTick, onNote, children }: RowProps) {
  const { t, f } = useI18n();
  const r = t.review;
  const closed = written || needNewPlan;
  const after = written ? ` · ${r.written}` : needNewPlan ? ` · ${r.needNewPlan}` : "";
  return (
    <li className={closed ? "finding-row closed" : "finding-row"}>
      <div className="fix-head">
        <input
          type="checkbox"
          aria-label={f(r.change, { n, where })}
          checked={choice.ticked}
          disabled={readOnly || disabled || closed}
          onChange={(e) => onTick([n], e.target.checked)}
        />
        <span className="node-count">
          {n}. {where}
          {after}
        </span>
      </div>
      {children}
      {readOnly ? (
        choice.note && (
          <div className="why">
            <span className="becomes-label">{r.note}</span> {choice.note}
          </div>
        )
      ) : (
        <input
          type="text"
          className="review-note"
          value={choice.note ?? ""}
          maxLength={MAX_NOTE}
          placeholder={r.notePlaceholder}
          aria-label={f(r.noteOn, { n })}
          disabled={disabled}
          onChange={(e) => onNote(n, e.target.value)}
        />
      )}
    </li>
  );
}
