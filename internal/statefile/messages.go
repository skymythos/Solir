package statefile

import (
	"encoding/json"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

type Messages[T proto.Message] []T

func (list Messages[T]) MarshalJSON() ([]byte, error) {
	encoded := make([]json.RawMessage, len(list))
	for i, item := range list {
		raw, err := protojson.Marshal(item)
		if err != nil {
			return nil, err
		}
		encoded[i] = raw
	}
	return json.Marshal(encoded)
}

func (list *Messages[T]) UnmarshalJSON(data []byte) error {
	var encoded []json.RawMessage
	if err := json.Unmarshal(data, &encoded); err != nil {
		return err
	}
	var prototype T
	messages := make(Messages[T], len(encoded))
	for i, raw := range encoded {
		message := prototype.ProtoReflect().New().Interface().(T)
		if err := protojson.Unmarshal(raw, message); err != nil {
			return err
		}
		messages[i] = message
	}
	*list = messages
	return nil
}
