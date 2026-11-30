import { useState, useEffect, useLayoutEffect, useCallback } from "react";
import {
  isStillHunted,
  parseHunted,
  pruneHunted,
  utcDay,
  type HuntedCurrent,
  type HuntedMap,
} from "../utils/huntedSpots";

function read(ns: (key: string) => string, key: string): HuntedMap {
  try {
    return parseHunted(localStorage.getItem(ns(key)));
  } catch {
    return {};
  }
}

export interface HuntedSpots {
  /** True while the station is marked, from today (UTC), and its band/mode/reference are unchanged. */
  isHunted: (stationKey: string, current: HuntedCurrent) => boolean;
  /** Marks the station as hunted, or clears the mark if it is currently marked. */
  toggle: (stationKey: string, current: HuntedCurrent) => void;
}

/**
 * Per-user "Already Hunted" marks for one spot source (#138), kept in localStorage. A mark is
 * keyed by station, not by spot row (spot ids change with every new spot), and holds only for the
 * UTC day, band, mode and reference it was made for; `isHunted` re-checks all of that on every
 * call, and an effect drops marks that no longer hold for stations in `currentByKey` (memoize it).
 * Follows useItemPrefs's callsign handling: the first read can run before the callsign is known,
 * so it is repeated once the callsign resolves, and nothing is written until then.
 */
export function useHuntedSpots(
  ns: (key: string) => string,
  key: string,
  callsign: string,
  currentByKey: ReadonlyMap<string, HuntedCurrent>,
): HuntedSpots {
  const [marks, setMarks] = useState<HuntedMap>(() => read(ns, key));

  useLayoutEffect(() => {
    if (!callsign) return;
    setMarks(read(ns, key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callsign]);

  useEffect(() => {
    if (!callsign) return;
    setMarks((prev) => pruneHunted(prev, currentByKey, utcDay()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callsign, currentByKey]);

  useEffect(() => {
    if (!callsign) return;
    try {
      if (Object.keys(marks).length === 0) localStorage.removeItem(ns(key));
      else localStorage.setItem(ns(key), JSON.stringify(marks));
    } catch {
      // Storage unavailable (private window, blocked site data): the marks just won't persist.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, callsign]);

  const isHunted = useCallback(
    (stationKey: string, current: HuntedCurrent) => isStillHunted(marks[stationKey], current, utcDay()),
    [marks],
  );

  const toggle = useCallback((stationKey: string, current: HuntedCurrent) => {
    setMarks((prev) => {
      const today = utcDay();
      if (isStillHunted(prev[stationKey], current, today)) {
        const next = { ...prev };
        delete next[stationKey];
        return next;
      }
      return { ...prev, [stationKey]: { day: today, ...current } };
    });
  }, []);

  return { isHunted, toggle };
}
