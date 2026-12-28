package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/redact"
)

const (
	maxShellActionsPerProject   = 50
	maxShellActionNameLen       = 64
	maxShellActionDescLen       = 200
	maxShellActionCommandLen    = 4000
	defaultShellActionTimeout   = 600
	minShellActionTimeout       = 10
	maxShellActionTimeout       = 3600
	shellActionPendingWindow    = 60 * time.Second
	maxShellActionOutputChars   = 256 * 1024
	maxShellActionChunkBytes    = 128 * 1024
	maxShellActionErrorLen      = 500
	defaultShellActionRunsLimit = 30
	maxShellActionRunsLimit     = 100
)

type ProjectShellActionResponse struct {
	ID             string  `json:"id"`
	WorkspaceID    string  `json:"workspace_id"`
	ProjectID      string  `json:"project_id"`
	Name           string  `json:"name"`
	Description    string  `json:"description"`
	Command        string  `json:"command"`
	WorkingDirMode string  `json:"working_dir_mode"`
	TargetDaemonID string  `json:"target_daemon_id"`
	TimeoutSeconds int32   `json:"timeout_seconds"`
	Position       int32   `json:"position"`
	CreatedByID    *string `json:"created_by_id"`
	CreatedAt      string  `json:"created_at"`
	UpdatedAt      string  `json:"updated_at"`
}

type ProjectShellActionRunResponse struct {
	ID              string  `json:"id"`
	WorkspaceID     string  `json:"workspace_id"`
	ProjectID       string  `json:"project_id"`
	ActionID        string  `json:"action_id"`
	IssueID         *string `json:"issue_id"`
	RuntimeID       string  `json:"runtime_id"`
	DaemonID        string  `json:"daemon_id"`
	ActionName      string  `json:"action_name"`
	Command         string  `json:"command"`
	WorkingDir      string  `json:"working_dir"`
	TimeoutSeconds  int32   `json:"timeout_seconds"`
	ActorType       string  `json:"actor_type"`
	ActorID         *string `json:"actor_id"`
	Status          string  `json:"status"`
	CancelRequested bool    `json:"cancel_requested"`
	ExitCode        *int32  `json:"exit_code"`
	Output          *string `json:"output,omitempty"`
	Error           string  `json:"error"`
	CreatedAt       string  `json:"created_at"`
	StartedAt       *string `json:"started_at"`
	CompletedAt     *string `json:"completed_at"`
	UpdatedAt       string  `json:"updated_at"`
}

type UpsertProjectShellActionRequest struct {
	Name           string `json:"name"`
	Description    string `json:"description"`
	Command        string `json:"command"`
	WorkingDirMode string `json:"working_dir_mode"`
	TargetDaemonID string `json:"target_daemon_id"`
	TimeoutSeconds *int32 `json:"timeout_seconds"`
}

type RunProjectShellActionRequest struct {
	IssueID        string `json:"issue_id"`
	TargetDaemonID string `json:"target_daemon_id"`
}

type DaemonShellActionRun struct {
	ID                 string `json:"id"`
	WorkspaceID        string `json:"workspace_id"`
	ProjectID          string `json:"project_id"`
	ActionID           string `json:"action_id"`
	IssueID            string `json:"issue_id,omitempty"`
	ActionName         string `json:"action_name"`
	Command            string `json:"command"`
	WorkingDir         string `json:"working_dir"`
	FallbackWorkingDir string `json:"fallback_working_dir,omitempty"`
	TimeoutSeconds     int32  `json:"timeout_seconds"`
}

type DaemonShellActionOutputRequest struct {
	Chunk string `json:"chunk"`
}

type DaemonShellActionCompleteRequest struct {
	Status   string `json:"status"`
	ExitCode *int32 `json:"exit_code"`
	Error    string `json:"error"`
}

func projectShellActionToResponse(a db.ProjectShellAction) ProjectShellActionResponse {
	return ProjectShellActionResponse{
		ID:             uuidToString(a.ID),
		WorkspaceID:    uuidToString(a.WorkspaceID),
		ProjectID:      uuidToString(a.ProjectID),
		Name:           a.Name,
		Description:    a.Description,
		Command:        a.Command,
		WorkingDirMode: a.WorkingDirMode,
		TargetDaemonID: a.TargetDaemonID,
		TimeoutSeconds: a.TimeoutSeconds,
		Position:       a.Position,
		CreatedByID:    uuidToPtr(a.CreatedByID),
		CreatedAt:      timestampToString(a.CreatedAt),
		UpdatedAt:      timestampToString(a.UpdatedAt),
	}
}

func effectiveShellActionRunStatus(status string, createdAt pgtype.Timestamptz, now time.Time) string {
	if status == "pending" && createdAt.Valid && now.Sub(createdAt.Time) > shellActionPendingWindow {
		return "expired"
	}
	return status
}

func projectShellActionRunToResponse(r db.ProjectShellActionRun, includeOutput bool, now time.Time) ProjectShellActionRunResponse {
	var exitCode *int32
	if r.ExitCode.Valid {
		v := r.ExitCode.Int32
		exitCode = &v
	}
	resp := ProjectShellActionRunResponse{
		ID:              uuidToString(r.ID),
		WorkspaceID:     uuidToString(r.WorkspaceID),
		ProjectID:       uuidToString(r.ProjectID),
		ActionID:        uuidToString(r.ActionID),
		IssueID:         uuidToPtr(r.IssueID),
		RuntimeID:       uuidToString(r.RuntimeID),
		DaemonID:        r.DaemonID,
		ActionName:      r.ActionName,
		Command:         r.Command,
		WorkingDir:      r.WorkingDir,
		TimeoutSeconds:  r.TimeoutSeconds,
		ActorType:       r.ActorType,
		ActorID:         uuidToPtr(r.ActorID),
		Status:          effectiveShellActionRunStatus(r.Status, r.CreatedAt, now),
		CancelRequested: r.CancelRequested,
		ExitCode:        exitCode,
		Error:           r.Error,
		CreatedAt:       timestampToString(r.CreatedAt),
		StartedAt:       timestampToPtr(r.StartedAt),
		CompletedAt:     timestampToPtr(r.CompletedAt),
		UpdatedAt:       timestampToString(r.UpdatedAt),
	}
	if includeOutput {
		out := r.Output
		resp.Output = &out
	}
	return resp
}

func projectShellActionRunSummaryToResponse(r db.ListProjectShellActionRunsRow, now time.Time) ProjectShellActionRunResponse {
	var exitCode *int32
	if r.ExitCode.Valid {
		v := r.ExitCode.Int32
		exitCode = &v
	}
	return ProjectShellActionRunResponse{
		ID:              uuidToString(r.ID),
		WorkspaceID:     uuidToString(r.WorkspaceID),
		ProjectID:       uuidToString(r.ProjectID),
		ActionID:        uuidToString(r.ActionID),
		IssueID:         uuidToPtr(r.IssueID),
		RuntimeID:       uuidToString(r.RuntimeID),
		DaemonID:        r.DaemonID,
		ActionName:      r.ActionName,
		Command:         r.Command,
		WorkingDir:      r.WorkingDir,
		TimeoutSeconds:  r.TimeoutSeconds,
		ActorType:       r.ActorType,
		ActorID:         uuidToPtr(r.ActorID),
		Status:          effectiveShellActionRunStatus(r.Status, r.CreatedAt, now),
		CancelRequested: r.CancelRequested,
		ExitCode:        exitCode,
		Error:           r.Error,
		CreatedAt:       timestampToString(r.CreatedAt),
		StartedAt:       timestampToPtr(r.StartedAt),
		CompletedAt:     timestampToPtr(r.CompletedAt),
		UpdatedAt:       timestampToString(r.UpdatedAt),
	}
}

func validateShellActionRequest(req *UpsertProjectShellActionRequest) (string, string, string, string, string, int32, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return "", "", "", "", "", 0, errors.New("name is required")
	}
	if utf8.RuneCountInString(name) > maxShellActionNameLen {
		return "", "", "", "", "", 0, errors.New("name must be at most 64 characters")
	}
	desc := strings.TrimSpace(req.Description)
	if utf8.RuneCountInString(desc) > maxShellActionDescLen {
		return "", "", "", "", "", 0, errors.New("description must be at most 200 characters")
	}
	command := strings.TrimSpace(req.Command)
	if command == "" {
		return "", "", "", "", "", 0, errors.New("command is required")
	}
	if utf8.RuneCountInString(command) > maxShellActionCommandLen {
		return "", "", "", "", "", 0, errors.New("command must be at most 4000 characters")
	}
	mode := strings.TrimSpace(req.WorkingDirMode)
	if mode == "" {
		mode = "issue_or_project"
	}
	if mode != "issue_or_project" && mode != "project_only" {
		return "", "", "", "", "", 0, errors.New("working_dir_mode must be issue_or_project or project_only")
	}
	targetDaemonID := strings.TrimSpace(req.TargetDaemonID)
	timeout := int32(defaultShellActionTimeout)
	if req.TimeoutSeconds != nil {
		timeout = *req.TimeoutSeconds
		if timeout < minShellActionTimeout || timeout > maxShellActionTimeout {
			return "", "", "", "", "", 0, errors.New("timeout_seconds must be between 10 and 3600")
		}
	}
	return name, desc, command, mode, targetDaemonID, timeout, nil
}

func (h *Handler) requireShellActionMember(w http.ResponseWriter, r *http.Request, project db.Project) (db.Member, bool) {
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "human membership required for shell quick actions")
		return db.Member{}, false
	}
	member, ok := h.requireWorkspaceMember(w, r, uuidToString(project.WorkspaceID), "project not found")
	if !ok {
		return db.Member{}, false
	}
	if member.Role == "guest" {
		writeError(w, http.StatusForbidden, "guests cannot manage or run shell quick actions")
		return db.Member{}, false
	}
	return member, true
}

func (h *Handler) ListProjectShellActions(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	actions, err := h.Queries.ListProjectShellActions(r.Context(), db.ListProjectShellActionsParams{
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list project shell actions")
		return
	}
	resp := make([]ProjectShellActionResponse, len(actions))
	for i, a := range actions {
		resp[i] = projectShellActionToResponse(a)
	}
	writeJSON(w, http.StatusOK, map[string]any{"actions": resp, "total": len(resp)})
}

func (h *Handler) CreateProjectShellAction(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if _, ok := h.requireShellActionMember(w, r, project); !ok {
		return
	}
	var req UpsertProjectShellActionRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name, desc, command, mode, targetDaemonID, timeout, err := validateShellActionRequest(&req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	count, err := h.Queries.CountProjectShellActions(r.Context(), db.CountProjectShellActionsParams{
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check shell action limit")
		return
	}
	if count >= maxShellActionsPerProject {
		writeError(w, http.StatusConflict, "project shell action limit reached")
		return
	}
	created, err := h.Queries.CreateProjectShellAction(r.Context(), db.CreateProjectShellActionParams{
		WorkspaceID:    project.WorkspaceID,
		ProjectID:      project.ID,
		Name:           name,
		Description:    desc,
		Command:        command,
		WorkingDirMode: mode,
		TargetDaemonID: targetDaemonID,
		TimeoutSeconds: timeout,
		Position:       int32(count),
		CreatedByID:    optionalActorUUID(requestUserID(r)),
	})
	if err != nil {
		slog.Warn("create project shell action failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to create shell action")
		return
	}
	h.publishShellActionChanged(uuidToString(project.WorkspaceID), project.ID)
	writeJSON(w, http.StatusCreated, projectShellActionToResponse(created))
}

func (h *Handler) UpdateProjectShellAction(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if _, ok := h.requireShellActionMember(w, r, project); !ok {
		return
	}
	actionID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "actionId"), "action_id")
	if !ok {
		return
	}
	var req UpsertProjectShellActionRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name, desc, command, mode, targetDaemonID, timeout, err := validateShellActionRequest(&req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := h.Queries.UpdateProjectShellAction(r.Context(), db.UpdateProjectShellActionParams{
		ID:             actionID,
		WorkspaceID:    project.WorkspaceID,
		ProjectID:      project.ID,
		Name:           name,
		Description:    desc,
		Command:        command,
		WorkingDirMode: mode,
		TargetDaemonID: targetDaemonID,
		TimeoutSeconds: timeout,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "shell action not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update shell action")
		return
	}
	h.publishShellActionChanged(uuidToString(project.WorkspaceID), project.ID)
	writeJSON(w, http.StatusOK, projectShellActionToResponse(updated))
}

func (h *Handler) DeleteProjectShellAction(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if _, ok := h.requireShellActionMember(w, r, project); !ok {
		return
	}
	actionID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "actionId"), "action_id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetProjectShellAction(r.Context(), db.GetProjectShellActionParams{
		ID:          actionID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "shell action not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load shell action")
		return
	}
	if err := h.Queries.DeleteProjectShellAction(r.Context(), db.DeleteProjectShellActionParams{
		ID:          actionID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete shell action")
		return
	}
	h.publishShellActionChanged(uuidToString(project.WorkspaceID), project.ID)
	w.WriteHeader(http.StatusNoContent)
}

type localDirBinding struct {
	daemonID  string
	localPath string
}

func parseProjectLocalDirBindings(resources []db.ProjectResource) []localDirBinding {
	out := make([]localDirBinding, 0)
	for _, res := range resources {
		if res.ResourceType != "local_directory" {
			continue
		}
		var ref struct {
			DaemonID  string `json:"daemon_id"`
			LocalPath string `json:"local_path"`
		}
		if err := json.Unmarshal(res.ResourceRef, &ref); err != nil {
			continue
		}
		did := strings.TrimSpace(ref.DaemonID)
		path := strings.TrimSpace(ref.LocalPath)
		if did == "" || path == "" {
			continue
		}
		out = append(out, localDirBinding{daemonID: did, localPath: path})
	}
	return out
}

func resolveIssueWorkDirOnDaemon(tasks []db.AgentTaskQueue, runtimes []db.AgentRuntime, daemonID string) string {
	localRuntimes := make(map[pgtype.UUID]struct{})
	for _, rt := range runtimes {
		if rt.DaemonID.Valid && rt.DaemonID.String == daemonID {
			localRuntimes[rt.ID] = struct{}{}
		}
	}
	if len(localRuntimes) == 0 {
		return ""
	}
	var latest *db.AgentTaskQueue
	for i := range tasks {
		t := &tasks[i]
		if _, ok := localRuntimes[t.RuntimeID]; !ok {
			continue
		}
		workDir := strings.TrimSpace(t.WorkDir.String)
		durableDir := strings.TrimSpace(t.DurableWorkDir.String)
		isTerminal := t.Status == "completed" || t.Status == "failed" || t.Status == "cancelled"
		if workDir == "" && !(isTerminal && durableDir != "") {
			continue
		}
		if latest == nil || t.CreatedAt.Time.After(latest.CreatedAt.Time) {
			latest = t
		}
	}
	if latest == nil {
		return ""
	}
	isTerminal := latest.Status == "completed" || latest.Status == "failed" || latest.Status == "cancelled"
	if isTerminal && latest.DurableWorkDir.Valid && strings.TrimSpace(latest.DurableWorkDir.String) != "" {
		return strings.TrimSpace(latest.DurableWorkDir.String)
	}
	if latest.WorkDir.Valid {
		return strings.TrimSpace(latest.WorkDir.String)
	}
	return ""
}

func (h *Handler) RunProjectShellAction(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	member, ok := h.requireShellActionMember(w, r, project)
	if !ok {
		return
	}
	actionID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "actionId"), "action_id")
	if !ok {
		return
	}
	var req RunProjectShellActionRequest
	if r.Body != nil {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&req); err != nil && !errors.Is(err, http.ErrBodyReadAfterClose) && err.Error() != "EOF" {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}

	action, err := h.Queries.GetProjectShellAction(r.Context(), db.GetProjectShellActionParams{
		ID:          actionID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "shell action not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load shell action")
		return
	}

	var issueUUID pgtype.UUID
	if trimmedIssue := strings.TrimSpace(req.IssueID); trimmedIssue != "" {
		parsedIssueID, ok := parseUUIDOrBadRequest(w, trimmedIssue, "issue_id")
		if !ok {
			return
		}
		issue, err := h.Queries.GetIssue(r.Context(), parsedIssueID)
		if err != nil || issue.WorkspaceID != project.WorkspaceID || !issue.ProjectID.Valid || issue.ProjectID != project.ID {
			writeError(w, http.StatusNotFound, "issue not found in project")
			return
		}
		issueUUID = issue.ID
	}

	resources, err := h.Queries.ListProjectResources(r.Context(), project.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load project resources")
		return
	}
	bindings := parseProjectLocalDirBindings(resources)
	if len(bindings) == 0 {
		writeError(w, http.StatusConflict, "project has no local folder configured on any machine")
		return
	}

	runtimes, err := h.Queries.ListAgentRuntimes(r.Context(), project.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list workspace runtimes")
		return
	}

	preferredDaemonID := strings.TrimSpace(req.TargetDaemonID)
	pinnedDaemonID := strings.TrimSpace(action.TargetDaemonID)
	selectedBinding, selectedRuntime, statusCode, errMsg := h.selectShellActionTarget(r, member, bindings, runtimes, pinnedDaemonID, preferredDaemonID)
	if errMsg != "" {
		writeError(w, statusCode, errMsg)
		return
	}

	workingDir := selectedBinding.localPath
	fallbackWorkingDir := ""
	if issueUUID.Valid && action.WorkingDirMode == "issue_or_project" {
		if tasks, err := h.Queries.ListTasksByIssue(r.Context(), issueUUID); err == nil {
			if issueDir := resolveIssueWorkDirOnDaemon(tasks, runtimes, selectedBinding.daemonID); issueDir != "" && issueDir != workingDir {
				workingDir = issueDir
				fallbackWorkingDir = selectedBinding.localPath
			}
		}
	}

	run, err := h.Queries.CreateProjectShellActionRun(r.Context(), db.CreateProjectShellActionRunParams{
		WorkspaceID:        project.WorkspaceID,
		ProjectID:          project.ID,
		ActionID:           action.ID,
		IssueID:            issueUUID,
		RuntimeID:          selectedRuntime.ID,
		DaemonID:           selectedBinding.daemonID,
		ActionName:         action.Name,
		Command:            action.Command,
		WorkingDir:         workingDir,
		FallbackWorkingDir: fallbackWorkingDir,
		TimeoutSeconds:     action.TimeoutSeconds,
		ActorType:          "member",
		ActorID:            optionalActorUUID(requestUserID(r)),
	})
	if err != nil {
		slog.Warn("create project shell action run failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to queue shell action run")
		return
	}

	h.requestDaemonPendingWork(uuidToString(selectedRuntime.ID), protocol.PendingWorkKindShellAction)
	h.publishShellActionRunUpdated(run)
	writeJSON(w, http.StatusAccepted, projectShellActionRunToResponse(run, true, time.Now()))
}

func (h *Handler) selectShellActionTarget(
	r *http.Request,
	member db.Member,
	bindings []localDirBinding,
	runtimes []db.AgentRuntime,
	pinnedDaemonID, preferredDaemonID string,
) (localDirBinding, db.AgentRuntime, int, string) {
	findBinding := func(daemonID string) (localDirBinding, bool) {
		for _, b := range bindings {
			if b.daemonID == daemonID {
				return b, true
			}
		}
		return localDirBinding{}, false
	}
	findOnlineRuntime := func(daemonID string) (db.AgentRuntime, bool, bool) {
		foundAny := false
		foundAllowed := false
		for _, rt := range runtimes {
			if !rt.DaemonID.Valid || rt.DaemonID.String != daemonID {
				continue
			}
			foundAny = true
			if !h.canUseRuntimeForAgent(r, member, rt) {
				continue
			}
			foundAllowed = true
			if rt.Status == "online" {
				return rt, true, true
			}
		}
		return db.AgentRuntime{}, foundAny, foundAllowed
	}

	// Pinned daemon on the action takes precedence over an advisory preference.
	if pinnedDaemonID != "" {
		binding, ok := findBinding(pinnedDaemonID)
		if !ok {
			return localDirBinding{}, db.AgentRuntime{}, http.StatusConflict, "target machine has no local folder configured for this project"
		}
		rt, foundAny, foundAllowed := findOnlineRuntime(pinnedDaemonID)
		if rt.ID.Valid {
			return binding, rt, 0, ""
		}
		if foundAny && !foundAllowed {
			return localDirBinding{}, db.AgentRuntime{}, http.StatusForbidden, "you cannot use the target machine"
		}
		return localDirBinding{}, db.AgentRuntime{}, http.StatusConflict, "target machine is offline"
	}

	// If caller passed a preferred daemon (e.g. current desktop machine), try it first.
	if preferredDaemonID != "" {
		if binding, ok := findBinding(preferredDaemonID); ok {
			if rt, _, _ := findOnlineRuntime(preferredDaemonID); rt.ID.Valid {
				return binding, rt, 0, ""
			}
		}
	}

	// Otherwise pick the first binding whose machine is online and accessible.
	sawForbidden := false
	for _, binding := range bindings {
		rt, foundAny, foundAllowed := findOnlineRuntime(binding.daemonID)
		if rt.ID.Valid {
			return binding, rt, 0, ""
		}
		if foundAny && !foundAllowed {
			sawForbidden = true
		}
	}
	if sawForbidden {
		return localDirBinding{}, db.AgentRuntime{}, http.StatusForbidden, "you cannot use any machine configured for this project"
	}
	return localDirBinding{}, db.AgentRuntime{}, http.StatusConflict, "no online machine is available for this project"
}

func (h *Handler) ListProjectShellActionRuns(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var issueUUID pgtype.UUID
	if rawIssueID := strings.TrimSpace(r.URL.Query().Get("issue_id")); rawIssueID != "" {
		parsed, ok := parseUUIDOrBadRequest(w, rawIssueID, "issue_id")
		if !ok {
			return
		}
		issueUUID = parsed
	}
	limit := int32(defaultShellActionRunsLimit)
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
			if n > maxShellActionRunsLimit {
				n = maxShellActionRunsLimit
			}
			limit = int32(n)
		}
	}
	rows, err := h.Queries.ListProjectShellActionRuns(r.Context(), db.ListProjectShellActionRunsParams{
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
		IssueID:     issueUUID,
		RowLimit:    limit,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list shell action runs")
		return
	}
	now := time.Now()
	resp := make([]ProjectShellActionRunResponse, len(rows))
	for i, row := range rows {
		resp[i] = projectShellActionRunSummaryToResponse(row, now)
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": resp, "total": len(resp)})
}

func (h *Handler) GetProjectShellActionRun(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	runID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runId"), "run_id")
	if !ok {
		return
	}
	run, err := h.Queries.GetProjectShellActionRun(r.Context(), db.GetProjectShellActionRunParams{
		ID:          runID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "shell action run not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load shell action run")
		return
	}
	writeJSON(w, http.StatusOK, projectShellActionRunToResponse(run, true, time.Now()))
}

func (h *Handler) CancelProjectShellActionRun(w http.ResponseWriter, r *http.Request) {
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if _, ok := h.requireShellActionMember(w, r, project); !ok {
		return
	}
	runID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runId"), "run_id")
	if !ok {
		return
	}
	run, err := h.Queries.CancelPendingProjectShellActionRun(r.Context(), db.CancelPendingProjectShellActionRunParams{
		ID:          runID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err == nil {
		h.publishShellActionRunUpdated(run)
		writeJSON(w, http.StatusOK, projectShellActionRunToResponse(run, true, time.Now()))
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to cancel shell action run")
		return
	}

	run, err = h.Queries.RequestCancelRunningProjectShellActionRun(r.Context(), db.RequestCancelRunningProjectShellActionRunParams{
		ID:          runID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if err == nil {
		h.requestDaemonPendingWork(uuidToString(run.RuntimeID), protocol.PendingWorkKindShellActionCancel)
		h.publishShellActionRunUpdated(run)
		writeJSON(w, http.StatusOK, projectShellActionRunToResponse(run, true, time.Now()))
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to request cancel on shell action run")
		return
	}

	// Already terminal (or missing).
	existing, getErr := h.Queries.GetProjectShellActionRun(r.Context(), db.GetProjectShellActionRunParams{
		ID:          runID,
		WorkspaceID: project.WorkspaceID,
		ProjectID:   project.ID,
	})
	if getErr != nil {
		if errors.Is(getErr, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "shell action run not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load shell action run")
		return
	}
	writeJSON(w, http.StatusOK, projectShellActionRunToResponse(existing, true, time.Now()))
}

// Daemon endpoints

func (h *Handler) ClaimShellActionRuns(w http.ResponseWriter, r *http.Request) {
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	rows, err := h.Queries.ClaimProjectShellActionRuns(r.Context(), db.ClaimProjectShellActionRunsParams{
		RuntimeID:    rt.ID,
		PendingAfter: pgtype.Timestamptz{Time: time.Now().Add(-shellActionPendingWindow), Valid: true},
	})
	if err != nil {
		slog.Warn("claim shell action runs failed", "runtime_id", uuidToString(rt.ID), "error", err)
		writeError(w, http.StatusInternalServerError, "failed to claim shell action runs")
		return
	}
	out := make([]DaemonShellActionRun, 0, len(rows))
	for _, row := range rows {
		h.publishShellActionRunUpdated(row)
		out = append(out, DaemonShellActionRun{
			ID:                 uuidToString(row.ID),
			WorkspaceID:        uuidToString(row.WorkspaceID),
			ProjectID:          uuidToString(row.ProjectID),
			ActionID:           uuidToString(row.ActionID),
			IssueID:            uuidToString(row.IssueID),
			ActionName:         row.ActionName,
			Command:            row.Command,
			WorkingDir:         row.WorkingDir,
			FallbackWorkingDir: row.FallbackWorkingDir,
			TimeoutSeconds:     row.TimeoutSeconds,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": out})
}

func (h *Handler) ListCancelledShellActionRuns(w http.ResponseWriter, r *http.Request) {
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	ids, err := h.Queries.ListCancelledProjectShellActionRuns(r.Context(), rt.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list cancelled shell action runs")
		return
	}
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = uuidToString(id)
	}
	writeJSON(w, http.StatusOK, map[string]any{"run_ids": out})
}

func (h *Handler) AppendShellActionRunOutput(w http.ResponseWriter, r *http.Request) {
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	runID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runId"), "run_id")
	if !ok {
		return
	}
	var req DaemonShellActionOutputRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxShellActionChunkBytes+16*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	chunk := redact.Text(strings.ToValidUTF8(req.Chunk, "\uFFFD"))
	if len(chunk) > maxShellActionChunkBytes {
		chunk = strings.ToValidUTF8(chunk[len(chunk)-maxShellActionChunkBytes:], "")
	}
	row, err := h.Queries.AppendProjectShellActionRunOutput(r.Context(), db.AppendProjectShellActionRunOutputParams{
		ID:        runID,
		RuntimeID: rt.ID,
		Chunk:     chunk,
		MaxChars:  maxShellActionOutputChars,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "running shell action not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to append shell action output")
		return
	}
	if chunk != "" {
		payload := map[string]any{
			"project_id": uuidToString(row.ProjectID),
			"action_id":  uuidToString(row.ActionID),
			"run_id":     uuidToString(row.ID),
			"chunk":      chunk,
		}
		if row.IssueID.Valid {
			payload["issue_id"] = uuidToString(row.IssueID)
		}
		h.publish(protocol.EventProjectShellActionRunOutput, uuidToString(row.WorkspaceID), "system", "", payload)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"cancel_requested": row.CancelRequested})
}

func (h *Handler) CompleteShellActionRun(w http.ResponseWriter, r *http.Request) {
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	runID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runId"), "run_id")
	if !ok {
		return
	}
	var req DaemonShellActionCompleteRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	status := strings.TrimSpace(req.Status)
	if status != "succeeded" && status != "failed" && status != "cancelled" {
		status = "failed"
	}
	var exitCode pgtype.Int4
	if req.ExitCode != nil {
		exitCode = pgtype.Int4{Int32: *req.ExitCode, Valid: true}
	}
	errMsg := truncateRunes(redact.Text(strings.TrimSpace(req.Error)), maxShellActionErrorLen)
	run, err := h.Queries.CompleteProjectShellActionRun(r.Context(), db.CompleteProjectShellActionRunParams{
		ID:        runID,
		RuntimeID: rt.ID,
		Status:    status,
		ExitCode:  exitCode,
		Error:     errMsg,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "running shell action not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to complete shell action run")
		return
	}
	h.publishShellActionRunUpdated(run)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) publishShellActionChanged(workspaceID string, projectID pgtype.UUID) {
	h.publish(protocol.EventProjectShellActionChanged, workspaceID, "system", "", map[string]string{
		"project_id": uuidToString(projectID),
	})
}

func (h *Handler) publishShellActionRunUpdated(run db.ProjectShellActionRun) {
	payload := map[string]string{
		"project_id": uuidToString(run.ProjectID),
		"action_id":  uuidToString(run.ActionID),
		"run_id":     uuidToString(run.ID),
		"status":     run.Status,
	}
	if run.IssueID.Valid {
		payload["issue_id"] = uuidToString(run.IssueID)
	}
	h.publish(protocol.EventProjectShellActionRunUpdated, uuidToString(run.WorkspaceID), "system", "", payload)
}

func deleteProjectShellActionsInTx(ctx context.Context, qtx *db.Queries, workspaceID, projectID pgtype.UUID) error {
	if err := qtx.DeleteProjectShellActionRunsByProject(ctx, db.DeleteProjectShellActionRunsByProjectParams{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
	}); err != nil {
		return err
	}
	return qtx.DeleteProjectShellActionsByProject(ctx, db.DeleteProjectShellActionsByProjectParams{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
	})
}
