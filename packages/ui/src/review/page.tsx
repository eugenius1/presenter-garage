import { useEffect, useMemo, useState } from "react";
import type { ReviewData, ReviewSnapshot } from "@presenter-garage/core/lib/review-data";
import { useI18n } from "../i18n";
import { failure, fetchConnection } from "./connection";
import { ReviewView } from "./ReviewView";

/**
 * The review page as served or as its snapshot: served, it fetches the
 * review from beside itself, which is when the server records that the page
 * showed it (`markShown()`), and saves back there; as `review.html`, the
 * review is inside it.
 */

export function ReviewPage({ base, snapshot }: { base: string; snapshot?: ReviewSnapshot }) {
  const { t, f } = useI18n();
  const [loaded, setLoaded] = useState<{ data: ReviewData } | { error: string } | undefined>();
  const connection = useMemo(() => fetchConnection(base), [base]);

  useEffect(() => {
    if (snapshot) return;
    let live = true;
    fetch(`${base}review.json`)
      .then(async (response) => {
        if (!response.ok) throw await failure(response);
        return (await response.json()) as ReviewData;
      })
      .then(
        (data) => live && setLoaded({ data }),
        (e: unknown) => live && setLoaded({ error: e instanceof Error ? e.message : String(e) })
      );
    return () => {
      live = false;
    };
  }, [base, snapshot]);

  if (snapshot) return <ReviewView data={snapshot.review} snapshotAt={snapshot.at} />;
  if (!loaded) return <p className="review-status">{t.review.loading}</p>;
  if ("error" in loaded) {
    return (
      <p className="review-problem" role="alert">
        {f(t.review.cannotShow, { reason: loaded.error })}
      </p>
    );
  }
  return <ReviewView data={loaded.data} connection={connection} />;
}
