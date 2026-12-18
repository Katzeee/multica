// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  computeStickyThreadReply,
  IDLE_STICKY_THREAD_REPLY,
} from "./use-sticky-thread-reply";

describe("computeStickyThreadReply", () => {
  const viewport = { viewportTop: 0, viewportBottom: 800, bottomComposerHeight: 84 };

  it("ignores short threads that fit inside the viewport", () => {
    const result = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "short-1", top: 200, bottom: 760 }],
      prev: IDLE_STICKY_THREAD_REPLY,
      bottomComposerFocused: false,
    });
    expect(result).toEqual(IDLE_STICKY_THREAD_REPLY);
  });

  it("pins a long thread once enough of its body is in view and its tail extends below the viewport", () => {
    // Only barely peeking into the bottom of the viewport: not sticky yet.
    const peeking = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: 680, bottom: 1700 }],
      prev: IDLE_STICKY_THREAD_REPLY,
      bottomComposerFocused: false,
    });
    expect(peeking).toEqual(IDLE_STICKY_THREAD_REPLY);

    // Scrolled clearly into the long thread: pins and hides bottom composer with offscreen entrance.
    const entered = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: 400, bottom: 1420 }],
      prev: peeking,
      bottomComposerFocused: false,
    });
    expect(entered).toEqual({
      stickyThreadId: "long-1",
      hideBottomComposer: true,
      enteredFromOffscreen: true,
    });
  });

  it("applies hysteresis at the top threshold to avoid flicker on small upward scroll jiggles", () => {
    // enterTopLimit = 800 - max(84 + 96, 224) = 576; exit limit = 576 + 28 = 604.
    const prev = {
      stickyThreadId: "long-1",
      hideBottomComposer: true,
      enteredFromOffscreen: true,
    };

    const withinHysteresis = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: 590, bottom: 1600 }],
      prev,
      bottomComposerFocused: false,
    });
    expect(withinHysteresis.stickyThreadId).toBe("long-1");
    expect(withinHysteresis.enteredFromOffscreen).toBe(false);

    const pastHysteresis = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: 610, bottom: 1620 }],
      prev,
      bottomComposerFocused: false,
    });
    expect(pastHysteresis).toEqual(IDLE_STICKY_THREAD_REPLY);
  });

  it("keeps bottom composer hidden while the unstuck tail clears the bottom composer zone, then restores it", () => {
    const prev = {
      stickyThreadId: "long-1",
      hideBottomComposer: true,
      enteredFromOffscreen: false,
    };

    // Card tail has risen past viewportBottom (800) to 760: still overlapping the 84px bottom composer slot.
    const clearing = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: -240, bottom: 760 }],
      prev,
      bottomComposerFocused: false,
    });
    expect(clearing).toEqual({
      stickyThreadId: "long-1",
      hideBottomComposer: true,
      enteredFromOffscreen: false,
    });

    // Card tail is now completely above the bottom composer slot (716 = 800 - 84): restores bottom composer.
    const cleared = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: -300, bottom: 710 }],
      prev: clearing,
      bottomComposerFocused: false,
    });
    expect(cleared).toEqual(IDLE_STICKY_THREAD_REPLY);
  });

  it("does not replay offscreen entrance when re-entering a long thread from below", () => {
    const reentered = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: -240, bottom: 760 }],
      prev: IDLE_STICKY_THREAD_REPLY,
      bottomComposerFocused: false,
    });
    expect(reentered).toEqual({
      stickyThreadId: "long-1",
      hideBottomComposer: true,
      enteredFromOffscreen: false,
    });
  });

  it("keeps the bottom composer visible while the user is actively focused inside it", () => {
    const focused = computeStickyThreadReply({
      ...viewport,
      cards: [{ threadId: "long-1", top: 200, bottom: 1400 }],
      prev: IDLE_STICKY_THREAD_REPLY,
      bottomComposerFocused: true,
    });
    expect(focused).toEqual({
      stickyThreadId: "long-1",
      hideBottomComposer: false,
      enteredFromOffscreen: true,
    });
  });
});
