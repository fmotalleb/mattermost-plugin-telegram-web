// Server APIs for Telegram view tracking, chat actions, and a durable plugin-owned message scheduler.
// Pending schedules are private to this plugin; delivered messages are ordinary Mattermost posts.

package main

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
	"github.com/mattermost/mattermost/server/public/pluginapi"
	"github.com/mattermost/mattermost/server/public/pluginapi/cluster"
)

const (
	// Endpoint path (relative to /plugins/com.telegramweb.ui): POST records views, GET reports
	// counts plus the caller's own seen state. GET can also return viewer IDs on demand.
	viewsPath            = "/api/v1/views"
	uiConfigPath         = "/api/v1/ui-config"
	uiConfigChangedEvent = "ui_config_changed"
	// Searches a bounded history page; clients follow the before cursor to search older posts.
	channelSearchPath                = "/api/v1/channel-search"
	forwardPath                      = "/api/v1/forward"
	unmuteChannelPath                = "/api/v1/channel-unmute"
	overrideChannelNotificationsPath = "/api/v1/channel-notifications"

	maxPostIDsPerRequest  = 100
	channelSearchPageSize = 50
)

type Plugin struct {
	plugin.MattermostPlugin

	client            *pluginapi.Client
	scheduleJob       *cluster.Job
	todos             todoRepository
	workMu            sync.Mutex
	activeWork        int
	scheduleListMu    sync.Mutex
	scheduleListCache []*scheduledPost
	scheduleListAt    time.Time
}

// The hook also runs before activation. Publishing a change only tells clients to
// re-read configuration; it never exposes the rest of the server configuration.
func (p *Plugin) OnConfigurationChange() error {
	p.API.PublishWebSocketEvent(uiConfigChangedEvent, map[string]any{}, &model.WebsocketBroadcast{})
	return nil
}

func (p *Plugin) OnActivate() error {
	p.client = pluginapi.NewClient(p.API, p.Driver)
	if err := p.ensureViewTable(); err != nil {
		return err
	}
	if err := p.ensureTodoTable(); err != nil {
		return err
	}
	job, err := cluster.Schedule(p.API, "telegram-scheduled-posts", cluster.MakeWaitForInterval(30*time.Second), p.runScheduledPosts)
	if err != nil {
		return err
	}
	p.scheduleJob = job
	return nil
}

func (p *Plugin) OnDeactivate() error {
	if p.scheduleJob != nil {
		return p.scheduleJob.Close()
	}
	return nil
}

func (p *Plugin) ServeHTTP(_ *plugin.Context, w http.ResponseWriter, r *http.Request) {
	path := strings.TrimSuffix(r.URL.Path, "/")
	switch {
	case strings.HasSuffix(path, uiConfigPath):
		if r.Method != http.MethodGet {
			if !setResponseHeader(w, "Allow", http.MethodGet) {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		p.handleUIConfig(w, r)
	case strings.HasSuffix(path, foldersPath):
		p.handleFolders(w, r)
	case strings.HasSuffix(path, todoPath), strings.Contains(path, todoPath+"/"):
		p.handleTodos(w, r)
	case strings.Contains(path, schedulePath+"/"):
		p.handleDeleteScheduledPost(w, r, strings.TrimPrefix(path[strings.Index(path, schedulePath):], schedulePath+"/"))
	case strings.HasSuffix(path, schedulePath):
		if r.Method != http.MethodPost && r.Method != http.MethodGet {
			if !setResponseHeader(w, "Allow", "GET, POST") {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		p.handleScheduledPosts(w, r)
	case strings.HasSuffix(path, unmuteChannelPath), strings.HasSuffix(path, overrideChannelNotificationsPath):
		if r.Method != http.MethodPost {
			if !setResponseHeader(w, "Allow", http.MethodPost) {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if strings.HasSuffix(path, unmuteChannelPath) {
			p.handleUnmuteChannel(w, r)
		} else {
			p.handleOverrideChannelNotifications(w, r)
		}
	case strings.HasSuffix(path, viewsPath):
		switch r.Method {
		case http.MethodPost:
			p.handleRecordViews(w, r)
		case http.MethodGet:
			p.handleViewStats(w, r)
		default:
			if !setResponseHeader(w, "Allow", "GET, POST") {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		}
	case strings.HasSuffix(path, channelSearchPath):
		if r.Method != http.MethodPost {
			if !setResponseHeader(w, "Allow", http.MethodPost) {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		p.handleChannelSearch(w, r)
	case strings.HasSuffix(path, forwardPath):
		if r.Method != http.MethodPost {
			if !setResponseHeader(w, "Allow", http.MethodPost) {
				return
			}
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		p.handleForward(w, r)
	default:
		if w.Header() == nil {
			return
		}
		http.NotFound(w, r)
	}
}

// Only the non-sensitive UI flag is exposed to authenticated users.
func (p *Plugin) handleUIConfig(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Mattermost-User-Id") == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var config struct{ UseAppleEmoji bool }
	if err := p.API.LoadPluginConfiguration(&config); err != nil {
		writeError(w, http.StatusInternalServerError, "configuration unavailable")
		return
	}
	if !setResponseHeader(w, "Cache-Control", "no-store") {
		return
	}
	writeJSON(w, map[string]bool{"appleEmoji": config.UseAppleEmoji})
}

// Forward a post with fresh file metadata so attachments remain attached to both posts.
func (p *Plugin) handleForward(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var body struct {
		PostID    string `json:"post_id"`
		ChannelID string `json:"channel_id"`
	}
	if err := decodeRequest(w, r, &body); err != nil || !model.IsValidId(body.PostID) || !model.IsValidId(body.ChannelID) {
		writeError(w, http.StatusBadRequest, "valid post_id and channel_id are required")
		return
	}
	source, appErr := p.API.GetPost(body.PostID)
	if appErr != nil || source == nil || source.DeleteAt != 0 || source.Type != "" {
		writeError(w, http.StatusNotFound, "post not found")
		return
	}
	if _, appErr = p.API.GetChannelMember(source.ChannelId, userID); appErr != nil {
		writeError(w, http.StatusForbidden, "source channel access required")
		return
	}
	if _, appErr = p.API.GetChannelMember(body.ChannelID, userID); appErr != nil || !p.API.HasPermissionToChannel(userID, body.ChannelID, model.PermissionCreatePost) {
		writeError(w, http.StatusForbidden, "destination posting permission required")
		return
	}
	var fileIDs []string
	if len(source.FileIds) > 0 {
		fileIDs, appErr = p.API.CopyFileInfos(userID, []string(source.FileIds))
		if appErr != nil {
			writeError(w, http.StatusInternalServerError, "could not copy attachments")
			return
		}
	}
	forwarded := &model.Post{
		UserId:    userID,
		ChannelId: body.ChannelID,
		Message:   source.Message,
		FileIds:   fileIDs,
		Props:     model.StringInterface{"tgw_forwarded_from": source.Id, "tgw_forwarded_user": source.UserId},
	}
	if author, authorErr := p.API.GetUser(source.UserId); authorErr == nil && author != nil {
		forwarded.Props["tgw_forwarded_name"] = author.Username
	}
	created, appErr := p.API.CreatePost(forwarded)
	if appErr != nil {
		writeError(w, http.StatusBadRequest, "could not forward post")
		return
	}
	writeJSON(w, created)
}

// handleChannelSearch scans the caller's own channel history rather than Mattermost's global
// text index. The membership check is essential: plugin endpoints run with server credentials,
// so callers must not be able to use one to read a channel they cannot access.
func (p *Plugin) handleChannelSearch(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}

	if r.Context().Err() != nil {
		return
	}
	if !p.acquireWork(w) {
		return
	}
	defer p.releaseWork()
	var body struct {
		ChannelID string `json:"channel_id"`
		Term      string `json:"term"`
		Before    string `json:"before"`
	}
	if err := decodeRequest(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}
	body.Term = strings.TrimSpace(body.Term)
	if !model.IsValidId(body.ChannelID) || body.Term == "" || len(body.Term) > 1024 || (body.Before != "" && !model.IsValidId(body.Before)) {
		writeError(w, http.StatusBadRequest, "valid channel_id, term and cursor are required")
		return
	}
	if member, err := p.API.GetChannelMember(body.ChannelID, userID); err != nil || member == nil {
		writeError(w, http.StatusForbidden, "channel access required")
		return
	}
	if r.Context().Err() != nil {
		return
	}
	var list *model.PostList
	var appErr *model.AppError
	if body.Before != "" {
		cursor, err := p.API.GetPost(body.Before)
		if err != nil || cursor == nil || cursor.ChannelId != body.ChannelID {
			writeError(w, http.StatusBadRequest, "invalid search cursor")
			return
		}
		if r.Context().Err() != nil {
			return
		}
		list, appErr = p.API.GetPostsBefore(body.ChannelID, body.Before, 0, channelSearchPageSize)
	} else {
		list, appErr = p.API.GetPostsForChannel(body.ChannelID, 0, channelSearchPageSize)
	}
	if r.Context().Err() != nil {
		return
	}
	if appErr != nil {
		writeError(w, 500, "could not load channel history")
		return
	}
	posts := map[string]*model.Post{}
	order := []string{}
	next := ""
	if list != nil {
		needle := strings.ToLower(body.Term)
		size := 0
		processed := 0
		for _, id := range list.Order {
			if r.Context().Err() != nil {
				return
			}
			if processed >= channelSearchPageSize {
				break
			}
			post := list.Posts[id]
			if post == nil || post.ChannelId != body.ChannelID || id == body.Before {
				continue
			}
			if post.DeleteAt == 0 && strings.Contains(strings.ToLower(post.Message), needle) {
				data, err := json.Marshal(post)
				if err != nil {
					writeError(w, 500, "could not encode search results")
					return
				}
				if size+len(data) > 1024*1024 {
					if processed == 0 {
						writeError(w, http.StatusRequestEntityTooLarge, "search result exceeds response limit")
						return
					}
					break
				}
				size += len(data)
				if posts[id] == nil {
					posts[id] = post
					order = append(order, id)
				}
			}
			processed++
			next = id
		}
		if len(list.Order) < channelSearchPageSize && processed == len(list.Order) {
			next = ""
		}
	}
	writeJSON(w, map[string]any{"order": order, "posts": posts, "next_before": next})
}

// --------------------------------------------------------------------------- handlers

func (p *Plugin) handleRecordViews(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}

	var body struct {
		PostIDs []string `json:"post_ids"`
	}
	if err := decodeRequest(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	ids := validPostIDs(body.PostIDs)
	if len(ids) == 0 {
		writeJSON(w, map[string]any{"recorded": 0})
		return
	}

	posts := map[string]*model.Post{}
	for _, id := range ids {
		post, appErr := p.API.GetPost(id)
		if appErr == nil && post != nil {
			posts[id] = post
		}
	}

	// A user may only record views inside channels they belong to.
	channelOK := map[string]bool{}
	now := model.GetMillis()
	recorded := 0
	for _, id := range ids {
		post, ok := posts[id]
		if !ok || post.DeleteAt > 0 {
			continue
		}
		allowed, seen := channelOK[post.ChannelId]
		if !seen {
			_, memberErr := p.API.GetChannelMember(post.ChannelId, userID)
			allowed = memberErr == nil
			channelOK[post.ChannelId] = allowed
		}
		if !allowed {
			continue
		}
		if err := p.recordView(userID, post.Id, post.ChannelId, now); err != nil {
			p.API.LogWarn("could not record view", "post_id", post.Id, "error", err.Error())
			continue
		}
		recorded++
	}

	writeJSON(w, map[string]any{"recorded": recorded})
}

func (p *Plugin) handleViewStats(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}

	ids := validPostIDs(strings.Split(r.URL.Query().Get("post_ids"), ","))
	if len(ids) == 0 {
		writeJSON(w, map[string]any{"counts": map[string]int{}, "seen": map[string]bool{}, "viewers": map[string][]string{}})
		return
	}
	// The endpoint runs with plugin credentials. Restrict even aggregate counts and viewer IDs
	// to posts in a channel the caller can currently access.
	ids = p.accessiblePostIDs(userID, ids)
	if len(ids) == 0 {
		writeJSON(w, map[string]any{"counts": map[string]int{}, "seen": map[string]bool{}, "viewers": map[string][]string{}})
		return
	}

	counts, err := p.viewCounts(ids)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load view counts")
		return
	}
	seen, err := p.seenPostIDs(userID, ids)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load seen state")
		return
	}

	response := map[string]any{"counts": counts, "seen": seen}
	if r.URL.Query().Get("include_viewers") == "true" {
		viewers, viewedAt, err := p.viewUserIDs(ids)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not load viewers")
			return
		}
		response["viewers"] = viewers
		response["viewed_at"] = viewedAt
	}
	writeJSON(w, response)
}

// --------------------------------------------------------------------------- helpers

func validPostIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] || !model.IsValidId(id) {
			continue
		}
		seen[id] = true
		out = append(out, id)
		if len(out) == maxPostIDsPerRequest {
			break
		}
	}
	return out
}

// accessiblePostIDs filters a request through the current channel membership. The cache keeps a
// multi-post request from repeatedly looking up the same channel.
func (p *Plugin) accessiblePostIDs(userID string, ids []string) []string {
	channelOK := map[string]bool{}
	allowed := make([]string, 0, len(ids))
	for _, id := range ids {
		post, appErr := p.API.GetPost(id)
		if appErr != nil || post == nil || post.DeleteAt > 0 {
			continue
		}
		canRead, known := channelOK[post.ChannelId]
		if !known {
			_, memberErr := p.API.GetChannelMember(post.ChannelId, userID)
			canRead = memberErr == nil
			channelOK[post.ChannelId] = canRead
		}
		if canRead {
			allowed = append(allowed, id)
		}
	}
	return allowed
}

// inPlaceholders builds "(?, ?, ?)" / "($1, $2, $3)" for an IN list.
func (p *Plugin) inPlaceholders(start, count int) string {
	parts := make([]string, count)
	for i := 0; i < count; i++ {
		if p.client.Store.DriverName() == "postgres" {
			parts[i] = "$" + strconv.Itoa(start+i)
		} else {
			parts[i] = "?"
		}
	}
	return "(" + strings.Join(parts, ", ") + ")"
}

func (p *Plugin) ph(n int) string {
	if p.client.Store.DriverName() == "postgres" {
		return "$" + strconv.Itoa(n)
	}
	return "?"
}

// Mattermost's RPC response writer can return nil when its Header RPC fails (for
// example, after the request connection closes). Abandon that response rather than
// panicking in Header.Set and taking down the entire plugin process.
func setResponseHeader(w http.ResponseWriter, key, value string) bool {
	header := w.Header()
	if header == nil {
		return false
	}
	header.Set(key, value)
	return true
}

func writeJSON(w http.ResponseWriter, payload any) {
	if !setResponseHeader(w, "Content-Type", "application/json") {
		return
	}
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	if !setResponseHeader(w, "Content-Type", "application/json") {
		return
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"message": message})
}
