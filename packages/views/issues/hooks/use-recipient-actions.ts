"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  parseFreshSessionIdleMinutes,
  sessionIdleMs,
  shouldDefaultFreshSession,
} from "@multica/core/agents";
import { issueTasksOptions } from "@multica/core/issues/queries";
import { useCommentComposerStore } from "@multica/core/issues/stores";
import {
  agentRunState,
  recipientActions,
  recipientRouting,
  resolveRecipientAction,
  type AgentRunState,
  type RecipientAction,
  type RecipientRouting,
} from "@multica/core/issues/run-steering";
import { useCurrentWorkspace } from "@multica/core/paths";
import { agentListOptions } from "@multica/core/workspace/queries";
import type { Agent, AgentTask, CommentTriggerPreviewAgent } from "@multica/core/types";

const NO_TASKS: AgentTask[] = [];
const NO_AGENTS: Agent[] = [];
const ACTIVE_STATUSES = new Set<AgentTask["status"]>(["queued", "deferred", "dispatched", "waiting_local_directory", "running"]);
const NO_CHOICES: Record<string, RecipientAction> = {};
// Cap single setTimeout delay to stay within signed 32-bit timer limits (~24.8d).
const MAX_TIMER_MS = 2_147_483_000;

export interface RecipientEntry {
  agent: CommentTriggerPreviewAgent;
  state: AgentRunState;
  action: RecipientAction;
  actions: RecipientAction[];
  /** True when the agent's configured idle threshold elapsed so fresh session is the default. */
  freshByDefault?: boolean;
  /** Elapsed idle milliseconds since the last resumable session activity, if known. */
  idleMs?: number | null;
}

/**
 * The composer's per-recipient choice. The preview decides WHO receives the
 * message (existing trigger rules); each recipient's live run on this issue
 * decides what can happen to it: steer a running turn, fold into a queued
 * run, or start a new one.
 */
export function useRecipientActions({
  issueId,
  agents,
  allowSteer,
  steerByDefault: steerHere,
  resetKey,
}: {
  issueId: string;
  agents: CommentTriggerPreviewAgent[];
  /** False for edits: an edit neither steers nor stops a run. */
  allowSteer: boolean;
  /** Whether a running turn takes the message by default from this composer. */
  steerByDefault: (task: AgentTask) => boolean;
  /** Choices reset when the composer's context changes. */
  resetKey: string;
}) {
  // Every comment row mounts this hook for its edit composer, so it reads only
  // the active runs of its own recipients: with none (the usual idle row) it
  // neither fetches nor re-renders on unrelated task events.
  const agentKey = agents.map((agent) => agent.id).join(",");
  const selectActive = useCallback((all: AgentTask[]) => {
    const ids = new Set(agentKey.split(","));
    return all.filter((task) => ids.has(task.agent_id) && ACTIVE_STATUSES.has(task.status));
  }, [agentKey]);
  const { data: tasks = NO_TASKS } = useQuery({
    ...issueTasksOptions(issueId),
    enabled: !!issueId && agents.length > 0,
    select: selectActive,
  });

  const wsId = useCurrentWorkspace()?.id ?? "";
  const selectWorkspaceAgents = useCallback((all: Agent[]) => {
    const ids = new Set(agentKey.split(","));
    return all.filter((agent) => ids.has(agent.id));
  }, [agentKey]);
  const { data: workspaceAgents = NO_AGENTS } = useQuery({
    ...agentListOptions(wsId),
    enabled: wsId !== "" && agents.length > 0,
    select: selectWorkspaceAgents,
  });

  const idleMinutesByAgent = useMemo(() => {
    const map = new Map<string, number>();
    for (const agent of workspaceAgents) {
      const minutes = parseFreshSessionIdleMinutes(agent.runtime_config);
      if (minutes !== null) map.set(agent.id, minutes);
    }
    return map;
  }, [workspaceAgents]);

  // Re-evaluate once when the earliest configured idle threshold is crossed
  // while the composer stays open; user-locked choices remain untouched.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    let soonestRemaining = Infinity;
    const currentNow = Date.now();
    for (const agent of agents) {
      const threshold = idleMinutesByAgent.get(agent.id);
      if (!threshold || !agent.last_session_activity_at) continue;
      const elapsed = sessionIdleMs(agent.last_session_activity_at, currentNow);
      if (elapsed === null) continue;
      const remaining = threshold * 60_000 - elapsed;
      if (remaining > 0 && remaining < soonestRemaining) {
        soonestRemaining = remaining;
      }
    }
    if (!Number.isFinite(soonestRemaining)) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(500, soonestRemaining + 500));
    const timer = window.setTimeout(() => setNowMs(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [agents, idleMinutesByAgent, nowMs]);

  // The personal default can turn steering off for every composer; it only
  // decides what happens without a per-message choice.
  const steerWithoutChoice = useCommentComposerStore((s) => s.runningAgentReply !== "after_run");
  const steerByDefault = useCallback(
    (task: AgentTask) => steerWithoutChoice && steerHere(task),
    [steerWithoutChoice, steerHere],
  );
  const [chosen, setChosen] = useState<Record<string, RecipientAction>>(NO_CHOICES);

  useEffect(() => {
    setChosen(NO_CHOICES);
  }, [resetKey]);

  // Forget choices for agents that are no longer recipients (an @mention removed).
  useEffect(() => {
    const visible = new Set(agents.map((agent) => agent.id));
    setChosen((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([id]) => visible.has(id)));
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [agents]);

  const recipients = useMemo<RecipientEntry[]>(() => {
    const referenceNow = Math.max(nowMs, Date.now());
    return agents.map((agent) => {
      const state = agentRunState(tasks, agent.id);
      const canStartFresh = Boolean(agent.last_session_activity_at);
      const idleMinutes = idleMinutesByAgent.get(agent.id) ?? null;
      const idleMs = sessionIdleMs(agent.last_session_activity_at, referenceNow);
      const freshByDefault =
        state.kind === "idle" &&
        canStartFresh &&
        shouldDefaultFreshSession(agent.last_session_activity_at, idleMinutes, referenceNow);
      const opts = {
        canSteer: allowSteer,
        canRestart: allowSteer,
        steerByDefault: state.kind === "running" && steerByDefault(state.task),
        canStartFresh,
        freshByDefault,
      };
      return {
        agent,
        state,
        action: resolveRecipientAction(state, chosen[agent.id], opts),
        actions: recipientActions(state, opts),
        freshByDefault,
        idleMs,
      };
    });
  }, [agents, tasks, chosen, allowSteer, steerByDefault, idleMinutesByAgent, nowMs]);

  const setAction = useCallback((agentId: string, action: RecipientAction) => {
    setChosen((prev) => (prev[agentId] === action ? prev : { ...prev, [agentId]: action }));
  }, []);

  const reset = useCallback(() => {
    setChosen(NO_CHOICES);
  }, []);

  const routing = useMemo<RecipientRouting>(() => recipientRouting(recipients.map((r) => ({
    agentId: r.agent.id, action: r.action, state: r.state,
  }))), [recipients]);

  return { recipients, routing, setAction, reset };
}
