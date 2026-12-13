import { useCallback, useMemo, useState } from "react";

/** Which songs are folded, by a key of the caller's, and the ways to fold and open them. */
export function useFolded() {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (key: string) =>
      setFolded((before) => {
        const after = new Set(before);
        if (!after.delete(key)) after.add(key);
        return after;
      }),
    []
  );
  const foldAll = useCallback((keys: Iterable<string>) => setFolded(new Set(keys)), []);
  const openAll = useCallback(() => setFolded(new Set()), []);
  return useMemo(() => ({ isFolded: (key: string) => folded.has(key), toggle, foldAll, openAll }), [folded, toggle, foldAll, openAll]);
}
