package main

import (
	"fmt"
	"io"
	"net"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	dialLimit   = 3 * time.Second
	rpcDeadline = 30 * time.Second
)

func dialClef(socket string) (net.Conn, error) {
	return net.DialTimeout("unix", socket, dialLimit)
}

type client struct {
	conn net.Conn
	out  io.Writer
}

func (c *client) bootstrap() (*pb.BootstrapResponse, error) {
	var response pb.BootstrapResponse
	if err := c.call(pb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &pb.BootstrapRequest{}, &response); err != nil {
		return nil, err
	}
	return &response, nil
}

func (c *client) call(op pb.ClefOp, input, output proto.Message) error {
	body, err := proto.Marshal(input)
	if err != nil {
		return err
	}
	req := &pb.RpcRequest{ReqId: op.String(), Op: op, Payload: body}
	frame, err := proto.Marshal(req)
	if err != nil {
		return err
	}
	if err := c.conn.SetDeadline(time.Now().Add(rpcDeadline)); err != nil {
		return err
	}
	if err := bus.EncodeFrame(c.conn, bus.FrameKindRPCReq, frame); err != nil {
		return err
	}
	for {
		kind, data, err := bus.DecodeFrame(c.conn)
		if err != nil {
			return err
		}
		if kind != bus.FrameKindRPCRes {
			continue
		}
		var response pb.RpcResponse
		if err := proto.Unmarshal(data, &response); err != nil {
			return err
		}
		if response.GetReqId() != req.GetReqId() {
			return fmt.Errorf("unexpected reply to %s", op)
		}
		if !response.GetOk() {
			failure := response.GetError()
			return fmt.Errorf("%s failed: %s %s", op, failure.GetReason(), failure.GetDetail())
		}
		return proto.Unmarshal(response.GetPayload(), output)
	}
}
