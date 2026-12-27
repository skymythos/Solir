package bridgeindex

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"go.etcd.io/bbolt"
)

type IMRoute struct {
	PluginID        string `json:"pluginId"`
	ChatID          string `json:"chatId"`
	ThreadID        string `json:"threadId,omitempty"`
	SessionID       string `json:"sessionId"`
	ProjectID       string `json:"projectId,omitempty"`
	OwnerID         string `json:"ownerId,omitempty"`
	UpdatedAtUnixMs int64  `json:"updatedAtUnixMs"`
}

type NotificationOrigin struct {
	PluginID        string `json:"pluginId"`
	ChatID          string `json:"chatId"`
	MessageID       string `json:"messageId"`
	SessionID       string `json:"sessionId"`
	PRURL           string `json:"prUrl,omitempty"`
	OwnerID         string `json:"ownerId,omitempty"`
	CreatedAtUnixMs int64  `json:"createdAtUnixMs"`
}

func imRouteKey(pluginID, chatID, threadID string) string {
	pid := strings.TrimSpace(pluginID)
	cid := strings.TrimSpace(chatID)
	tid := strings.TrimSpace(threadID)
	if tid == "" {
		return pid + ":" + cid
	}
	return pid + ":" + cid + ":" + tid
}

func notifOriginKey(pluginID, chatID, messageID string) string {
	return strings.TrimSpace(pluginID) + ":" + strings.TrimSpace(chatID) + ":" + strings.TrimSpace(messageID)
}

func (s *Store) PutIMRoute(route IMRoute) error {
	if strings.TrimSpace(route.PluginID) == "" || strings.TrimSpace(route.ChatID) == "" || strings.TrimSpace(route.SessionID) == "" {
		return errors.New("pluginId, chatId, and sessionId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if route.UpdatedAtUnixMs == 0 {
		route.UpdatedAtUnixMs = s.now().UTC().UnixMilli()
	}
	key := imRouteKey(route.PluginID, route.ChatID, route.ThreadID)
	return putJSON(s.db, bucketIMRoutes, key, route)
}

func (s *Store) GetIMRoute(pluginID, chatID, threadID string) (IMRoute, bool, error) {
	if err := s.ensureOpen(); err != nil {
		return IMRoute{}, false, err
	}
	var out IMRoute
	ok, err := getJSON(s.db, bucketIMRoutes, imRouteKey(pluginID, chatID, threadID), &out)
	return out, ok, err
}

func (s *Store) GetIMRouteBySession(sessionID string) (IMRoute, bool, error) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return IMRoute{}, false, nil
	}
	if err := s.ensureOpen(); err != nil {
		return IMRoute{}, false, err
	}
	var best IMRoute
	var found bool
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketIMRoutes))
		if b == nil {
			return nil
		}
		return b.ForEach(func(_, v []byte) error {
			var r IMRoute
			if uErr := json.Unmarshal(v, &r); uErr != nil || r.SessionID != sid {
				return nil
			}
			if !found || r.UpdatedAtUnixMs >= best.UpdatedAtUnixMs {
				best = r
				found = true
			}
			return nil
		})
	})
	return best, found, err
}

func (s *Store) DeleteIMRoutesBySession(sessionID string) error {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	return s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketIMRoutes))
		if b == nil {
			return nil
		}
		var keys [][]byte
		err := b.ForEach(func(k, v []byte) error {
			var r IMRoute
			if uErr := json.Unmarshal(v, &r); uErr == nil && r.SessionID == sid {
				keys = append(keys, slices.Clone(k))
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, k := range keys {
			if dErr := b.Delete(k); dErr != nil {
				return dErr
			}
		}
		return nil
	})
}

func (s *Store) PutNotificationOrigin(origin NotificationOrigin) error {
	if strings.TrimSpace(origin.PluginID) == "" || strings.TrimSpace(origin.ChatID) == "" || strings.TrimSpace(origin.MessageID) == "" || strings.TrimSpace(origin.SessionID) == "" {
		return errors.New("pluginId, chatId, messageId, and sessionId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if origin.CreatedAtUnixMs == 0 {
		origin.CreatedAtUnixMs = s.now().UTC().UnixMilli()
	}
	key := notifOriginKey(origin.PluginID, origin.ChatID, origin.MessageID)
	return putJSON(s.db, bucketNotifOrigins, key, origin)
}

func (s *Store) GetNotificationOrigin(pluginID, chatID, messageID string) (NotificationOrigin, bool, error) {
	if err := s.ensureOpen(); err != nil {
		return NotificationOrigin{}, false, err
	}
	var out NotificationOrigin
	ok, err := getJSON(s.db, bucketNotifOrigins, notifOriginKey(pluginID, chatID, messageID), &out)
	return out, ok, err
}
