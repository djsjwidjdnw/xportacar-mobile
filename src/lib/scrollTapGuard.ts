// Taps on a list ignored after coming back to the app (O-1, December 2026 app test).
//
// React Native on Android sends "momentum scroll end" from a check it posts when
// a scroll is released. A finger that lands while the list is still gliding is
// taken by the ScrollView, which cancels that check without sending the end
// (ReactScrollView.cancelPostTouchScrolling); normally the finger's own lift
// starts a new check. When that touch ends in a cancel instead, because
// Android's Back or Home gesture took it over, no end ever comes. ScrollView
// then believes it is still scrolling (_isAnimating: the last begin is newer
// than the last end) and takes every later touch for itself, to "stop the
// scroll": cards and filter chips ignore taps until the next drag. Reproduced on
// the emulator: a fling, a Back gesture during the glide, back in the app, taps
// dead.
//
// The guard: after a touch ends or is cancelled, when momentum begins and when
// the app comes back, it looks at the ScrollView; if momentum began, no end came
// and the list has been still for SETTLED_MS, it records the missing end. A list
// that is really moving keeps sending scroll events and is left alone, and when
// React Native sends the end itself the guard does nothing. JS only (OTA-safe);
// it does nothing at all if a later React Native renames those fields.

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { AppState } from "react-native";

type ScrollViewInternals = { _lastMomentumScrollBeginTime?: unknown; _lastMomentumScrollEndTime?: unknown };
type HasScrollResponder = { getScrollResponder?: () => unknown };

const SETTLED_MS = 300;

/** Props to spread on a FlatList or ScrollView (no own handlers of the same names there). */
export function useScrollTapGuard(listRef: RefObject<HasScrollResponder | null>) {
  const lastScroll = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const check = useCallback(() => {
    timer.current = null;
    const sv = listRef.current?.getScrollResponder?.() as ScrollViewInternals | null | undefined;
    if (!sv) return;
    const begin = sv._lastMomentumScrollBeginTime;
    const end = sv._lastMomentumScrollEndTime;
    if (typeof begin !== "number" || typeof end !== "number" || end >= begin) return;
    const still = Date.now() - lastScroll.current;
    if (still < SETTLED_MS) {
      // Still moving (a real fling): look again once it has settled.
      timer.current = setTimeout(check, SETTLED_MS - still + 20);
      return;
    }
    sv._lastMomentumScrollEndTime = performance.now();
    if (__DEV__) console.log("[scrollTapGuard] momentum end never came: list released");
  }, [listRef]);

  const schedule = useCallback((ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(check, ms);
  }, [check]);

  // Back in the app: the list has not moved while it was away, check at once.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") schedule(50); });
    return () => {
      sub.remove();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [schedule]);

  return {
    onScroll: () => { lastScroll.current = Date.now(); },
    onMomentumScrollBegin: () => schedule(SETTLED_MS),
    onTouchEnd: () => schedule(SETTLED_MS),
    onTouchCancel: () => schedule(SETTLED_MS),
  };
}
