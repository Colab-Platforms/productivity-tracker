"use client";

// Polling is only a backup. The Socket.IO signals (lib/realtime.ts) are what refresh a screen; every extra timer keeps the database awake and costs money.
//
// useBackupPoll(load, ms, connected):
//   - every `ms`, ONLY while the tab is visible and the live connection is down;
//   - once when the tab comes back and the last load from here is older than `staleMs`.
// ms = 0 means no timer at all (reload on return only). Screens with no possible signal pass connected = false.

import { useEffect, useRef } from "react";

export function useBackupPoll(load: () => unknown, ms: number, connected = false, { enabled = true, staleMs = 5 * 60_000 }: { enabled?: boolean; staleMs?: number } = {}): void {
  const latest = useRef({ load, connected });
  useEffect(() => {
    latest.current = { load, connected };
  });

  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    const run = () => {
      last = Date.now();
      void latest.current.load();
    };
    const timer = ms > 0 ? setInterval(() => { if (!document.hidden && !latest.current.connected) run(); }, ms) : null;
    const back = () => {
      if (!document.hidden && Date.now() - last > staleMs) run();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [ms, enabled, staleMs]);
}
