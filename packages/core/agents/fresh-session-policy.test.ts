// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  FRESH_SESSION_IDLE_MINUTES_KEY,
  FRESH_SESSION_IDLE_PRESETS,
  parseFreshSessionIdleMinutes,
  sessionIdleMs,
  shouldDefaultFreshSession,
  withFreshSessionIdleMinutes,
} from "./fresh-session-policy";

describe("fresh-session-policy", () => {
  it("parses valid positive thresholds and treats missing or invalid values as off", () => {
    expect(parseFreshSessionIdleMinutes(undefined)).toBeNull();
    expect(parseFreshSessionIdleMinutes(null)).toBeNull();
    expect(parseFreshSessionIdleMinutes({})).toBeNull();
    expect(parseFreshSessionIdleMinutes({ [FRESH_SESSION_IDLE_MINUTES_KEY]: 0 })).toBeNull();
    expect(parseFreshSessionIdleMinutes({ [FRESH_SESSION_IDLE_MINUTES_KEY]: -5 })).toBeNull();
    expect(parseFreshSessionIdleMinutes({ [FRESH_SESSION_IDLE_MINUTES_KEY]: "60" })).toBeNull();
    expect(parseFreshSessionIdleMinutes({ [FRESH_SESSION_IDLE_MINUTES_KEY]: 60 })).toBe(60);
    expect(parseFreshSessionIdleMinutes({ [FRESH_SESSION_IDLE_MINUTES_KEY]: 60.9 })).toBe(60);
  });

  it("updates or clears the threshold while preserving unrelated runtime_config keys", () => {
    const base = { mode: "gateway", model_override: "custom", [FRESH_SESSION_IDLE_MINUTES_KEY]: 60 };
    expect(withFreshSessionIdleMinutes(base, 1440)).toEqual({
      mode: "gateway",
      model_override: "custom",
      [FRESH_SESSION_IDLE_MINUTES_KEY]: 1440,
    });
    expect(withFreshSessionIdleMinutes(base, null)).toEqual({
      mode: "gateway",
      model_override: "custom",
    });
    expect(withFreshSessionIdleMinutes(null, 5)).toEqual({
      [FRESH_SESSION_IDLE_MINUTES_KEY]: 5,
    });
  });

  it("computes idle elapsed time and checks threshold boundaries", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const oneHourAgo = "2026-12-18T11:00:00Z";
    const fiftyNineMinAgo = "2026-12-18T11:01:00Z";

    expect(sessionIdleMs(oneHourAgo, now)).toBe(60 * 60_000);
    expect(sessionIdleMs("not-a-date", now)).toBeNull();
    expect(shouldDefaultFreshSession(oneHourAgo, null, now)).toBe(false);
    expect(shouldDefaultFreshSession(null, 60, now)).toBe(false);
    expect(shouldDefaultFreshSession(fiftyNineMinAgo, 60, now)).toBe(false);
    expect(shouldDefaultFreshSession(oneHourAgo, 60, now)).toBe(true);
    expect(FRESH_SESSION_IDLE_PRESETS).toEqual([5, 60, 720, 1440, 4320, 10080]);
  });
});
