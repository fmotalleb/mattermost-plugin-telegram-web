package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/mattermost/mattermost/server/public/model"
)

const foldersPath = "/api/v1/folders"
const foldersChangedEvent = "folders_changed"
const maxFolderData = 128 * 1024

var folderIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
var personalFolderIDPattern = regexp.MustCompile(`^personal-[a-f0-9]{32}$`)
var folderIcons = []string{"folder", "chats", "heart", "star", "checklist", "plane", "group", "drafts", "contacts"}

type personalFolder struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Icon     string   `json:"icon"`
	Channels []string `json:"channels"`
}

type folderConfig struct {
	Version     int               `json:"version"`
	Revision    int               `json:"revision"`
	Order       []string          `json:"order"`
	Hidden      []string          `json:"hidden"`
	Shown       []string          `json:"shown"`
	LegacyOrder []string          `json:"legacyOrder"`
	Icons       map[string]string `json:"icons"`
	Personal    []personalFolder  `json:"personal"`
}

type folderEdit struct {
	Action   string   `json:"action"`
	ID       string   `json:"id"`
	Anchor   string   `json:"anchor"`
	After    bool     `json:"after"`
	Baseline []string `json:"baseline"`
	Hidden   bool     `json:"hidden"`
	Name     *string  `json:"name"`
	Icon     *string  `json:"icon"`
	Add      []string `json:"add"`
	Remove   []string `json:"remove"`
}

func (p *Plugin) readFolders(userID string) (folderConfig, []byte, error) {
	config := folderConfig{
		Version: 1, Order: []string{}, Hidden: []string{}, Shown: []string{}, LegacyOrder: []string{},
		Icons: map[string]string{}, Personal: []personalFolder{},
	}
	data, appErr := p.API.KVGet("folders_" + userID)
	if appErr != nil {
		return config, nil, appErr
	}
	if data != nil {
		if err := json.Unmarshal(data, &config); err != nil || config.Version != 1 {
			return config, nil, errors.New("invalid stored folder configuration")
		}
		return config, data, nil
	}

	// Import the old category-only order and icon preferences before the first folder edit.
	preferences, appErr := p.API.GetPreferencesForUser(userID)
	if appErr != nil {
		return config, nil, appErr
	}
	index := slices.IndexFunc(preferences, func(preference model.Preference) bool {
		return preference.Category == "com.telegramweb.ui" && preference.Name == "settings"
	})
	var legacy struct {
		TabOrder    []string          `json:"tabOrder"`
		FolderIcons map[string]string `json:"folderIcons"`
	}
	if index >= 0 && json.Unmarshal([]byte(preferences[index].Value), &legacy) == nil {
		for _, id := range legacy.TabOrder {
			if folderIDPattern.MatchString(id) {
				config.LegacyOrder = appendMissing(config.LegacyOrder, id)
			}
		}
		for id, icon := range legacy.FolderIcons {
			if folderIDPattern.MatchString(id) && slices.Contains(folderIcons, icon) {
				config.Icons[id] = icon
			}
		}
	}
	return config, nil, nil
}

func appendMissing(ids []string, additions ...string) []string {
	seen := make(map[string]bool, len(ids)+len(additions))
	for _, id := range ids {
		seen[id] = true
	}
	for _, id := range additions {
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	return ids
}

func removeFolderIDs(ids []string, removals ...string) []string {
	return slices.DeleteFunc(ids, func(id string) bool { return slices.Contains(removals, id) })
}

func (edit *folderEdit) valid() bool {
	if !folderIDPattern.MatchString(edit.ID) ||
		(edit.Icon != nil && !slices.Contains(folderIcons, *edit.Icon)) {
		return false
	}
	if edit.Name != nil {
		name := strings.TrimSpace(*edit.Name)
		edit.Name = &name
		if name == "" || utf8.RuneCountInString(name) > 80 {
			return false
		}
	}
	for _, ids := range [][]string{edit.Add, edit.Remove} {
		for _, id := range ids {
			if !model.IsValidId(id) {
				return false
			}
		}
	}
	switch edit.Action {
	case "create":
		return personalFolderIDPattern.MatchString(edit.ID) && edit.Name != nil && edit.Icon != nil
	case "update", "delete":
		return personalFolderIDPattern.MatchString(edit.ID)
	case "move":
		return edit.ID != edit.Anchor && folderIDPattern.MatchString(edit.Anchor) &&
			slices.Contains(edit.Baseline, edit.ID) && slices.Contains(edit.Baseline, edit.Anchor) &&
			!slices.ContainsFunc(edit.Baseline, func(id string) bool { return !folderIDPattern.MatchString(id) })
	case "visibility":
		return true
	case "icon":
		return edit.Icon != nil && !personalFolderIDPattern.MatchString(edit.ID)
	}
	return false
}

func (config *folderConfig) apply(edit folderEdit) (bool, bool) {
	index := slices.IndexFunc(config.Personal, func(folder personalFolder) bool { return folder.ID == edit.ID })
	switch edit.Action {
	case "create":
		if index >= 0 {
			return false, true
		}
		config.Personal = append(config.Personal, personalFolder{edit.ID, *edit.Name, *edit.Icon, appendMissing([]string{}, edit.Add...)})
	case "update":
		if index < 0 {
			return false, false
		}
		folder := &config.Personal[index]
		if edit.Name != nil {
			folder.Name = *edit.Name
		}
		if edit.Icon != nil {
			folder.Icon = *edit.Icon
		}
		folder.Channels = appendMissing(removeFolderIDs(folder.Channels, edit.Remove...), edit.Add...)
	case "delete":
		if index < 0 {
			return false, true
		}
		config.Personal = slices.Delete(config.Personal, index, index+1)
		config.Order = removeFolderIDs(config.Order, edit.ID)
		config.Hidden = removeFolderIDs(config.Hidden, edit.ID)
		config.Shown = removeFolderIDs(config.Shown, edit.ID)
	case "visibility":
		if personalFolderIDPattern.MatchString(edit.ID) && index < 0 {
			return false, false
		}
		if edit.Hidden {
			config.Hidden = appendMissing(config.Hidden, edit.ID)
			config.Shown = removeFolderIDs(config.Shown, edit.ID)
		} else {
			config.Hidden = removeFolderIDs(config.Hidden, edit.ID)
			config.Shown = appendMissing(config.Shown, edit.ID)
		}
	case "icon":
		config.Icons[edit.ID] = *edit.Icon
	case "move":
		missing := func(id string) bool {
			return personalFolderIDPattern.MatchString(id) && !slices.ContainsFunc(config.Personal, func(folder personalFolder) bool {
				return folder.ID == id
			})
		}
		if missing(edit.ID) || missing(edit.Anchor) {
			return false, false
		}
		baseline := slices.DeleteFunc(slices.Clone(edit.Baseline), missing)
		order := removeFolderIDs(appendMissing(config.Order, baseline...), edit.ID)
		at := slices.Index(order, edit.Anchor)
		if edit.After {
			at++
		}
		config.Order = slices.Insert(order, at, edit.ID)
	}
	return true, true
}

func (p *Plugin) handleFolders(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	if !setResponseHeader(w, "Cache-Control", "no-store") {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		setResponseHeader(w, "Allow", "GET, POST")
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var edit folderEdit
	if r.Method == http.MethodPost {
		if err := decodeRequest(w, r, &edit); err != nil || !edit.valid() {
			writeError(w, http.StatusBadRequest, "invalid folder changes")
			return
		}
	}
	for attempt := 0; attempt < 8; attempt++ {
		config, data, err := p.readFolders(userID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not load folders")
			return
		}
		if r.Method == http.MethodGet {
			writeJSON(w, config)
			return
		}
		changed, exists := config.apply(edit)
		if !exists {
			writeError(w, http.StatusConflict, "this folder was removed in another session")
			return
		}
		if !changed {
			writeJSON(w, config)
			return
		}
		config.Revision++
		next, err := json.Marshal(config)
		if err != nil || len(next) > maxFolderData {
			writeError(w, http.StatusRequestEntityTooLarge, "folder storage limit exceeded")
			return
		}
		saved, appErr := p.API.KVCompareAndSet("folders_"+userID, data, next)
		if appErr != nil {
			writeError(w, http.StatusInternalServerError, "could not save folders")
			return
		}
		if saved {
			p.API.PublishWebSocketEvent(foldersChangedEvent, map[string]any{"revision": config.Revision}, &model.WebsocketBroadcast{UserId: userID})
			writeJSON(w, config)
			return
		}
	}
	writeError(w, http.StatusConflict, "folders changed during this edit. Please retry")
}
