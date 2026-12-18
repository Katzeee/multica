"use client";

import { useEffect, useState, type RefObject } from "react";

export interface ThreadCardMeasure {
  threadId: string;
  top: number;
  bottom: number;
}

export interface StickyThreadReplyState {
  stickyThreadId: string | null;
  hideBottomComposer: boolean;
  /** True only when the thread became sticky while its reply box was below the viewport. */
  enteredFromOffscreen: boolean;
}

export const IDLE_STICKY_THREAD_REPLY: StickyThreadReplyState = {
  stickyThreadId: null,
  hideBottomComposer: false,
  enteredFromOffscreen: false,
};

const DEFAULT_BOTTOM_COMPOSER_HEIGHT = 84;
const MIN_LONG_THREAD_HEIGHT = 320;
const ENTER_VISIBLE_MIN_PX = 96;
const HYSTERESIS_PX = 28;
const BOTTOM_CLEARANCE_PX = 4;

/**
 * Pure geometry check for pinning a long thread's inline reply box at the bottom
 * of the issue scroll container and yielding the page-bottom "new thread" bar.
 *
 * A thread qualifies only when it is taller than the reading area above the
 * bottom composer, enough of its body has scrolled into view, and its natural
 * bottom still overlaps or lies below the bottom composer slot. Hysteresis at
 * the top edge prevents flicker on small scroll jiggles.
 */
export function computeStickyThreadReply({
  viewportTop,
  viewportBottom,
  bottomComposerHeight,
  cards,
  prev,
  bottomComposerFocused,
}: {
  viewportTop: number;
  viewportBottom: number;
  bottomComposerHeight: number;
  cards: readonly ThreadCardMeasure[];
  prev: StickyThreadReplyState;
  bottomComposerFocused: boolean;
}): StickyThreadReplyState {
  const viewportHeight = viewportBottom - viewportTop;
  if (viewportHeight <= 0 || cards.length === 0) {
    return IDLE_STICKY_THREAD_REPLY;
  }

  const bottomH =
    bottomComposerHeight > 0 ? bottomComposerHeight : DEFAULT_BOTTOM_COMPOSER_HEIGHT;
  const longThreadMinHeight = Math.max(
    MIN_LONG_THREAD_HEIGHT,
    viewportHeight - bottomH - 24,
  );
  const enterTopLimit =
    viewportBottom - Math.max(bottomH + ENTER_VISIBLE_MIN_PX, viewportHeight * 0.28);

  for (const card of cards) {
    const cardHeight = card.bottom - card.top;
    if (cardHeight <= longThreadMinHeight) continue;

    const isCurrent = prev.stickyThreadId === card.threadId;
    const topLimit = isCurrent ? enterTopLimit + HYSTERESIS_PX : enterTopLimit;
    const topReady = card.top <= topLimit;
    const bottomOverlaps = card.bottom > viewportBottom - bottomH + BOTTOM_CLEARANCE_PX;

    if (topReady && bottomOverlaps) {
      return {
        stickyThreadId: card.threadId,
        hideBottomComposer: !bottomComposerFocused,
        enteredFromOffscreen: !isCurrent && card.bottom > viewportBottom,
      };
    }
  }

  return IDLE_STICKY_THREAD_REPLY;
}

function sameState(a: StickyThreadReplyState, b: StickyThreadReplyState): boolean {
  return (
    a.stickyThreadId === b.stickyThreadId &&
    a.hideBottomComposer === b.hideBottomComposer &&
    a.enteredFromOffscreen === b.enteredFromOffscreen
  );
}

/**
 * Tracks whether the reader is currently inside a long comment thread whose
 * reply box lies below the viewport, using a single rAF-coalesced listener on
 * the issue scroll container.
 */
export function useStickyThreadReply({
  enabled,
  scrollContainerEl,
  timelineRef,
  composerRef,
}: {
  enabled: boolean;
  scrollContainerEl: HTMLElement | null;
  timelineRef: RefObject<HTMLDivElement | null>;
  composerRef: RefObject<HTMLDivElement | null>;
}): StickyThreadReplyState {
  const [state, setState] = useState<StickyThreadReplyState>(IDLE_STICKY_THREAD_REPLY);

  useEffect(() => {
    if (!enabled || !scrollContainerEl) {
      setState((prev) =>
        sameState(prev, IDLE_STICKY_THREAD_REPLY) ? prev : IDLE_STICKY_THREAD_REPLY,
      );
      return;
    }

    let frame = 0;

    const measure = () => {
      frame = 0;
      const timelineEl = timelineRef.current;
      if (!timelineEl) {
        setState((prev) =>
          sameState(prev, IDLE_STICKY_THREAD_REPLY) ? prev : IDLE_STICKY_THREAD_REPLY,
        );
        return;
      }

      const vp = scrollContainerEl.getBoundingClientRect();
      const composerEl = composerRef.current;
      const bottomComposerHeight = composerEl ? composerEl.offsetHeight : 0;
      const active = document.activeElement;
      const bottomComposerFocused = Boolean(composerEl && active && composerEl.contains(active));

      const nodes = timelineEl.querySelectorAll<HTMLElement>("[data-sticky-reply-thread]");
      const cards: ThreadCardMeasure[] = [];
      for (const node of nodes) {
        const threadId = node.dataset.stickyReplyThread;
        if (!threadId) continue;
        const rect = node.getBoundingClientRect();
        cards.push({ threadId, top: rect.top, bottom: rect.bottom });
      }

      setState((prev) => {
        const next = computeStickyThreadReply({
          viewportTop: vp.top,
          viewportBottom: vp.bottom,
          bottomComposerHeight,
          cards,
          prev,
          bottomComposerFocused,
        });
        return sameState(prev, next) ? prev : next;
      });
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };

    measure();
    scrollContainerEl.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });

    const composerEl = composerRef.current;
    composerEl?.addEventListener("focusin", schedule);
    composerEl?.addEventListener("focusout", schedule);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(schedule);
      ro.observe(scrollContainerEl);
      if (timelineRef.current) ro.observe(timelineRef.current);
      if (composerEl) ro.observe(composerEl);
    }

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scrollContainerEl.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      composerEl?.removeEventListener("focusin", schedule);
      composerEl?.removeEventListener("focusout", schedule);
      ro?.disconnect();
    };
  }, [enabled, scrollContainerEl, timelineRef, composerRef]);

  return state;
}
