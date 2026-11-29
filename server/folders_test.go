package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/mattermost/mattermost/server/public/model"
)

type folderTestAPI struct {
	*schedulingAPI
	preferences map[string]model.Preference
	events      []string
	eventMu     sync.Mutex
}

func (a *folderTestAPI) GetPreferencesForUser(userID string) ([]model.Preference, *model.AppError) {
	if pref, ok := a.preferences[userID]; ok {
		return []model.Preference{pref}, nil
	}
	return nil, nil
}

func (a *folderTestAPI) PublishWebSocketEvent(event string, _ map[string]any, broadcast *model.WebsocketBroadcast) {
	a.eventMu.Lock()
	defer a.eventMu.Unlock()
	a.events = append(a.events, event+":"+broadcast.UserId)
}

func TestFoldersAcrossSessions(t *testing.T) {
	const owner = "owner"
	const folder = "personal-0123456789abcdef0123456789abcdef"
	const town = "aaaaaaaaaaaaaaaaaaaaaaaaaa"
	const dm = "bbbbbbbbbbbbbbbbbbbbbbbbbb"
	plugin, mock := scheduleTestPlugin()
	api := &folderTestAPI{schedulingAPI: mock, preferences: map[string]model.Preference{
		owner: {Category: "com.telegramweb.ui", Name: "settings", Value: `{"tabOrder":["cat-work","cat-work","cat-dm"],"folderIcons":{"cat-work":"heart"}}`},
	}}
	plugin.API = api
	request := func(user, method, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, foldersPath, strings.NewReader(body))
		if user != "" {
			r.Header.Set("Mattermost-User-Id", user)
		}
		response := httptest.NewRecorder()
		plugin.ServeHTTP(nil, response, r)
		return response
	}
	load := func(user string) folderConfig {
		t.Helper()
		response := request(user, http.MethodGet, "")
		var config folderConfig
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &config) != nil {
			t.Fatalf("load: %d %s", response.Code, response.Body.String())
		}
		return config
	}
	post := func(body string) {
		t.Helper()
		if response := request(owner, http.MethodPost, body); response.Code != http.StatusOK {
			t.Errorf("edit: %d %s", response.Code, response.Body.String())
		}
	}

	if response := request("", http.MethodGet, ""); response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous read returned %d", response.Code)
	}
	config := load(owner)
	if !slices.Equal(config.LegacyOrder, []string{"cat-work", "cat-dm"}) || config.Icons["cat-work"] != "heart" {
		t.Fatalf("legacy settings were not imported: %+v", config)
	}
	create := `{"action":"create","id":"` + folder + `","name":"Inbox","icon":"chats","add":["` + town + `"]}`
	post(create)
	post(create)
	config = load(owner)
	if config.Revision != 1 || len(config.Personal) != 1 || !slices.Equal(config.Personal[0].Channels, []string{town}) {
		t.Fatalf("a later login did not get one saved folder: %+v", config)
	}
	// Separate sessions edit different fields with no shared client state.
	var sessions sync.WaitGroup
	for _, edit := range []string{
		`{"action":"update","id":"` + folder + `","name":"Projects"}`,
		`{"action":"update","id":"` + folder + `","add":["` + dm + `"]}`,
		`{"action":"move","id":"__todos","anchor":"__all","baseline":["__all","__unread","__todos","__drafts","cat-work","cat-dm","__contacts","` + folder + `"]}`,
		`{"action":"visibility","id":"__all","hidden":true}`,
	} {
		sessions.Go(func() { post(edit) })
	}
	sessions.Wait()
	config = load(owner)
	if config.Revision != 5 || config.Personal[0].Name != "Projects" ||
		!slices.Equal(config.Personal[0].Channels, []string{town, dm}) ||
		!slices.Equal(config.Hidden, []string{"__all"}) || config.Order[0] != "__todos" {
		t.Fatalf("concurrent edits were lost: %+v", config)
	}
	other := load("other-account")
	if other.Revision != 0 || len(other.Personal)+len(other.Hidden)+len(other.Order)+len(other.Icons) != 0 {
		t.Fatalf("another account saw owner folders: %+v", other)
	}
	post(`{"action":"delete","id":"` + folder + `"}`)
	config = load(owner)
	if len(config.Personal) != 0 || slices.Contains(config.Order, folder) {
		t.Fatalf("deleted folder was retained: %+v", config)
	}
	if len(api.events) != 6 || slices.ContainsFunc(api.events, func(event string) bool { return event != foldersChangedEvent+":"+owner }) {
		t.Fatalf("unexpected sync event recipients: %v", api.events)
	}
}
