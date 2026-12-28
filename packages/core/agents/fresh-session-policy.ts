// Per-agent idle threshold for defaulting issue comment triggers to a fresh
// LLM session. Persisted in `agent.runtime_config` so existing schemas and
// older backends remain compatible without a migration.

export const FRESH_SESSION_IDLE_MINUTES_KEY = "fresh_session_idle_minutes";

/** Preset idle durations in minutes: 5m, 1h, 12h, 24h, 3d, 7d. */
export const FRESH_SESSION_IDLE_PRESETS = [5, 60, 720, 1440, 4320, 10080] as const;

export type FreshSessionIdlePreset = (typeof FRESH_SESSION_IDLE_PRESETS)[number];

/** Reads a positive integer minute threshold from `agent.runtime_config`, or null when off. */
export function parseFreshSessionIdleMinutes(runtimeConfig: unknown): number | null {
  if (!runtimeConfig || typeof runtimeConfig !== "object" || Array.isArray(runtimeConfig)) {
    return null;
  }
  const raw = (runtimeConfig as Record<string, unknown>)[FRESH_SESSION_IDLE_MINUTES_KEY];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  return Math.floor(raw);
}

/** Returns a copy of `runtimeConfig` with `fresh_session_idle_minutes` updated or cleared. */
export function withFreshSessionIdleMinutes(
  runtimeConfig: unknown,
  minutes: number | null,
): Record<string, unknown> {
  const base =
    runtimeConfig && typeof runtimeConfig === "object" && !Array.isArray(runtimeConfig)
      ? { ...(runtimeConfig as Record<string, unknown>) }
      : {};
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
    delete base[FRESH_SESSION_IDLE_MINUTES_KEY];
  } else {
    base[FRESH_SESSION_IDLE_MINUTES_KEY] = Math.floor(minutes);
  }
  return base;
}

/** Elapsed idle time in ms since the last resumable session activity, or null if unknown. */
export function sessionIdleMs(
  lastSessionActivityAt: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!lastSessionActivityAt) return null;
  const ts = Date.parse(lastSessionActivityAt);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, nowMs - ts);
}

/** True when the agent's last resumable session has been idle for at least `idleMinutes`. */
export function shouldDefaultFreshSession(
  lastSessionActivityAt: string | null | undefined,
  idleMinutes: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!idleMinutes || !Number.isFinite(idleMinutes) || idleMinutes <= 0) return false;
  const elapsed = sessionIdleMs(lastSessionActivityAt, nowMs);
  if (elapsed === null) return false;
  return elapsed >= idleMinutes * 60_000;
}
