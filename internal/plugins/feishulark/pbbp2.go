package feishulark

import (
	"fmt"

	"google.golang.org/protobuf/encoding/protowire"
)

const (
	lastVarintField = 4
	firstBytesField = 5
	lastBytesField  = 9
)

const (
	FrameMethodControl uint64 = 0
	FrameMethodData    uint64 = 1

	HeaderType      = "type"
	HeaderMessageID = "message_id"
	HeaderSum       = "sum"
	HeaderSeq       = "seq"
	HeaderTraceID   = "trace_id"
	HeaderBizRT     = "biz_rt"

	MessageTypePing  = "ping"
	MessageTypePong  = "pong"
	MessageTypeEvent = "event"
	MessageTypeCard  = "card"
)

type Pbbp2Header struct {
	Key   string
	Value string
}

type Pbbp2Frame struct {
	SeqID           uint64
	LogID           uint64
	Service         uint64
	Method          uint64
	Headers         []Pbbp2Header
	PayloadEncoding string
	PayloadType     string
	Payload         []byte
	LogIDNew        string
}

func (f Pbbp2Frame) HeaderValue(key string) string {
	for _, h := range f.Headers {
		if h.Key == key {
			return h.Value
		}
	}
	return ""
}

func MarshalPbbp2Frame(f Pbbp2Frame) []byte {
	var b []byte
	if f.SeqID != 0 {
		b = protowire.AppendTag(b, 1, protowire.VarintType)
		b = protowire.AppendVarint(b, f.SeqID)
	}
	if f.LogID != 0 {
		b = protowire.AppendTag(b, 2, protowire.VarintType)
		b = protowire.AppendVarint(b, f.LogID)
	}
	if f.Service != 0 {
		b = protowire.AppendTag(b, 3, protowire.VarintType)
		b = protowire.AppendVarint(b, f.Service)
	}
	if f.Method != 0 {
		b = protowire.AppendTag(b, 4, protowire.VarintType)
		b = protowire.AppendVarint(b, f.Method)
	}
	for _, h := range f.Headers {
		hb := marshalPbbp2Header(h)
		b = protowire.AppendTag(b, 5, protowire.BytesType)
		b = protowire.AppendBytes(b, hb)
	}
	if f.PayloadEncoding != "" {
		b = protowire.AppendTag(b, 6, protowire.BytesType)
		b = protowire.AppendString(b, f.PayloadEncoding)
	}
	if f.PayloadType != "" {
		b = protowire.AppendTag(b, 7, protowire.BytesType)
		b = protowire.AppendString(b, f.PayloadType)
	}
	if len(f.Payload) > 0 {
		b = protowire.AppendTag(b, 8, protowire.BytesType)
		b = protowire.AppendBytes(b, f.Payload)
	}
	if f.LogIDNew != "" {
		b = protowire.AppendTag(b, 9, protowire.BytesType)
		b = protowire.AppendString(b, f.LogIDNew)
	}
	return b
}

func marshalPbbp2Header(h Pbbp2Header) []byte {
	var b []byte
	if h.Key != "" {
		b = protowire.AppendTag(b, 1, protowire.BytesType)
		b = protowire.AppendString(b, h.Key)
	}
	if h.Value != "" {
		b = protowire.AppendTag(b, 2, protowire.BytesType)
		b = protowire.AppendString(b, h.Value)
	}
	return b
}

func UnmarshalPbbp2Frame(data []byte) (Pbbp2Frame, error) {
	var out Pbbp2Frame
	for len(data) > 0 {
		num, kind, n := protowire.ConsumeTag(data)
		if n < 0 {
			return Pbbp2Frame{}, protowire.ParseError(n)
		}
		data = data[n:]
		consumed, err := decodePbbp2Field(&out, num, kind, data)
		if err != nil {
			return Pbbp2Frame{}, err
		}
		data = data[consumed:]
	}
	return out, nil
}

func decodePbbp2Field(out *Pbbp2Frame, num protowire.Number, kind protowire.Type, data []byte) (int, error) {
	switch {
	case num <= lastVarintField && kind == protowire.VarintType:
		v, n := protowire.ConsumeVarint(data)
		if n < 0 {
			return 0, protowire.ParseError(n)
		}
		assignPbbp2Varint(out, num, v)
		return n, nil
	case num >= firstBytesField && num <= lastBytesField && kind == protowire.BytesType:
		raw, n := protowire.ConsumeBytes(data)
		if n < 0 {
			return 0, protowire.ParseError(n)
		}
		if err := assignPbbp2Bytes(out, num, raw); err != nil {
			return 0, err
		}
		return n, nil
	default:
		n := protowire.ConsumeFieldValue(num, kind, data)
		if n < 0 {
			return 0, fmt.Errorf("pbbp2 invalid field %d: %w", num, protowire.ParseError(n))
		}
		return n, nil
	}
}

func assignPbbp2Varint(out *Pbbp2Frame, num protowire.Number, v uint64) {
	switch num {
	case 1:
		out.SeqID = v
	case 2:
		out.LogID = v
	case 3:
		out.Service = v
	case 4:
		out.Method = v
	}
}

func assignPbbp2Bytes(out *Pbbp2Frame, num protowire.Number, raw []byte) error {
	switch num {
	case 5:
		hdr, err := unmarshalPbbp2Header(raw)
		if err != nil {
			return err
		}
		out.Headers = append(out.Headers, hdr)
	case 6:
		out.PayloadEncoding = string(raw)
	case 7:
		out.PayloadType = string(raw)
	case 8:
		out.Payload = append([]byte(nil), raw...)
	case 9:
		out.LogIDNew = string(raw)
	}
	return nil
}

func unmarshalPbbp2Header(data []byte) (Pbbp2Header, error) {
	var h Pbbp2Header
	for len(data) > 0 {
		num, kind, n := protowire.ConsumeTag(data)
		if n < 0 {
			return Pbbp2Header{}, protowire.ParseError(n)
		}
		data = data[n:]
		if (num == 1 || num == 2) && kind == protowire.BytesType {
			s, vn := protowire.ConsumeString(data)
			if vn < 0 {
				return Pbbp2Header{}, protowire.ParseError(vn)
			}
			data = data[vn:]
			if num == 1 {
				h.Key = s
				continue
			}
			h.Value = s
			continue
		}
		vn := protowire.ConsumeFieldValue(num, kind, data)
		if vn < 0 {
			return Pbbp2Header{}, protowire.ParseError(vn)
		}
		data = data[vn:]
	}
	return h, nil
}
