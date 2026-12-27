package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/daemon"
)

const (
	recentBlocksLimit = 50
	agentCreateArgs   = 3
)

const usage = `Solir CLI
  slr status                                Show daemon status
  slr projects                              List projects
  slr sessions                              List sessions
  slr run [-tool ID] [-agent ID] [-project ID] <prompt>
  slr run -session ID <prompt>              Continue a session
  slr read <session-id>                     Read recent conversation blocks
  slr agent [list|create <name> <role>|export <id>]
  slr model list                            List runtime models
  slr im list                               List connected channels
  slr tui                                   Open the interactive command prompt
  slr version                               Print version and home

Start standalone solird with the same SOLIR_HOME before issuing commands.`

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "slr: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 {
		args = []string{"help"}
	}
	home, err := daemon.ResolveHome()
	if err != nil {
		return err
	}
	switch args[0] {
	case "version", "--version", "-v":
		_, err := fmt.Fprintf(out, "slr %s home=%s\n", daemon.Version, home)
		return err
	case "help", "--help", "-h":
		_, err := fmt.Fprintln(out, usage)
		return err
	case "tui":
		return interactive(in, out)
	}
	socket := daemon.SocketPath(home)
	conn, err := dialClef(socket)
	if err != nil {
		return fmt.Errorf("connect to standalone solird at %s: %w", socket, err)
	}
	defer func() { _ = conn.Close() }()
	client := &client{conn: conn, out: out}
	return client.dispatch(args[0], args[1:])
}

func interactive(in io.Reader, out io.Writer) error {
	if _, err := fmt.Fprintln(out, usage); err != nil {
		return err
	}
	scanner := bufio.NewScanner(in)
	for {
		if _, err := fmt.Fprint(out, "slr> "); err != nil {
			return err
		}
		if !scanner.Scan() {
			return scanner.Err()
		}
		args := strings.Fields(scanner.Text())
		if len(args) == 0 {
			continue
		}
		if args[0] == "exit" || args[0] == "quit" {
			return nil
		}
		if args[0] == "tui" {
			continue
		}
		if err := run(args, in, out); err != nil {
			if _, writeErr := fmt.Fprintln(out, err); writeErr != nil {
				return writeErr
			}
		}
	}
}

func (c *client) dispatch(command string, args []string) error {
	switch command {
	case "projects", "status":
		return c.printStatus(command)
	case "sessions":
		return c.listSessions()
	case "run":
		return c.submit(args)
	case "read":
		if len(args) != 1 {
			return errors.New("usage: slr read <session-id>")
		}
		return c.printMessage(pb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &pb.LoadSessionBlocksRequest{SessionId: args[0], Limit: recentBlocksLimit}, &pb.LoadSessionBlocksResponse{})
	case "agent":
		return c.agent(args)
	case "model", "im":
		if len(args) != 1 || args[0] != "list" {
			return fmt.Errorf("usage: slr %s list", command)
		}
		return c.listCatalog(command)
	default:
		return fmt.Errorf("unknown command %q (run 'slr help')", command)
	}
}

func (c *client) agent(args []string) error {
	if len(args) == 0 || (len(args) == 1 && args[0] == "list") {
		return c.printMessage(pb.ClefOp_CLEF_OP_PROFILES_LIST, &pb.ListProfilesRequest{}, &pb.ListProfilesResponse{})
	}
	if args[0] == "create" && len(args) >= agentCreateArgs {
		return c.printMessage(pb.ClefOp_CLEF_OP_PROFILES_UPSERT, &pb.AgentProfile{Name: args[1], Role: strings.Join(args[2:], " ")}, &pb.AgentProfile{})
	}
	if args[0] != "export" || len(args) != 2 {
		return errors.New("usage: slr agent list | create <name> <role> | export <id>")
	}
	var list pb.ListProfilesResponse
	if err := c.call(pb.ClefOp_CLEF_OP_PROFILES_LIST, &pb.ListProfilesRequest{}, &list); err != nil {
		return err
	}
	for _, profile := range list.GetProfiles() {
		if profile.GetId() == args[1] {
			return c.printJSON(profile)
		}
	}
	return fmt.Errorf("agent %q not found", args[1])
}

func (c *client) listCatalog(command string) error {
	if command == "im" {
		return c.printMessage(pb.ClefOp_CLEF_OP_PLUGINS_LIST, &pb.PluginsListRequest{}, &pb.PluginsListResponse{})
	}
	boot, err := c.bootstrap()
	if err != nil {
		return err
	}
	for _, cli := range boot.GetClis() {
		if _, err := fmt.Fprintf(c.out, "%s\t%s\t%s\n", cli.GetId(), cli.GetDefaultModel(), strings.Join(cli.GetModels(), ", ")); err != nil {
			return err
		}
	}
	return nil
}

func (c *client) listSessions() error {
	boot, err := c.bootstrap()
	if err != nil {
		return err
	}
	for _, session := range boot.GetSessions() {
		if _, err := fmt.Fprintf(c.out, "%s\t%s\t%s\n", session.GetId(), session.GetToolId(), session.GetTitle()); err != nil {
			return err
		}
	}
	return nil
}

func (c *client) submit(args []string) error {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	flags.SetOutput(c.out)
	existing := flags.String("session", "", "Continue this session")
	create := &pb.CreateSessionRequest{}
	flags.StringVar(&create.ToolId, "tool", "", "Runtime ID")
	flags.StringVar(&create.AgentProfileId, "agent", "", "Agent profile ID")
	flags.StringVar(&create.ProjectId, "project", "", "Project ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	prompt := strings.TrimSpace(strings.Join(flags.Args(), " "))
	if prompt == "" {
		return errors.New("usage: slr run <prompt>")
	}
	sessionID, err := c.targetSessionID(*existing, create)
	if err != nil {
		return err
	}
	request := &pb.SendPromptRequest{SessionId: sessionID, Prompt: prompt}
	var result pb.SendPromptResponse
	if err := c.call(pb.ClefOp_CLEF_OP_SESSION_SEND, request, &result); err != nil {
		return err
	}
	_, err = fmt.Fprintf(c.out, "session=%s run=%s\n", sessionID, result.GetRunId())
	return err
}

func (c *client) targetSessionID(id string, create *pb.CreateSessionRequest) (string, error) {
	if id != "" {
		if create.GetToolId() != "" || create.GetProjectId() != "" || create.GetAgentProfileId() != "" {
			return "", errors.New("an existing session supplies its own project, agent and runtime")
		}
		return id, nil
	}
	var session pb.Session
	if err := c.call(pb.ClefOp_CLEF_OP_SESSION_CREATE, create, &session); err != nil {
		return "", err
	}
	if session.GetId() == "" {
		return "", errors.New("session creation returned no ID")
	}
	return session.GetId(), nil
}

func (c *client) printMessage(op pb.ClefOp, req, res proto.Message) error {
	if err := c.call(op, req, res); err != nil {
		return err
	}
	return c.printJSON(res)
}

func (c *client) printJSON(msg proto.Message) error {
	raw, err := protojson.MarshalOptions{Indent: "  "}.Marshal(msg)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(c.out, string(raw))
	return err
}

func (c *client) printStatus(command string) error {
	boot, err := c.bootstrap()
	if err != nil {
		return err
	}
	if command == "status" {
		return c.printJSON(boot.GetP2P())
	}
	for _, pr := range boot.GetProjects() {
		if _, err := fmt.Fprintf(c.out, "%s\t%s\n", pr.GetId(), pr.GetName()); err != nil {
			return err
		}
	}
	return nil
}
