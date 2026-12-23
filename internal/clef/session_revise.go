package clef

import clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"

func historyChanged() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "HISTORY_CHANGED", I18NKey: "err.history_changed", Detail: "This conversation changed. Reload it before editing."}
}
