import {
  ClefOp,
  ProjectConfigGetRequestSchema,
  ProjectConfigResponseSchema,
} from "@solir/protocol";
import type { StaveStoreApi } from "../state/types";
import { localProjectMain } from "../types/threadPanel";
import type { ClefClient } from "./client";
import { mapProjectConfigResponse } from "./workspaceOpsMappers";

interface ConfigContext {
  readonly store: StaveStoreApi;
  readonly clef: ClefClient;
}

function beginRequest(store: StaveStoreApi, projectId: string) {
  const start = store.getState();
  const main = localProjectMain(start);
  const request = {
    projectId,
    activeProjectId: start.activeProjectId,
    verificationRunId:
      (main?.projectId === projectId && main.verifiedChange?.verificationRunId) || "",
  };
  const prior = start.projectConfig;
  store.setState({
    projectConfigRequest: request,
    ...(prior?.verifiedCommit && { projectConfig: { ...prior, verifiedCommit: "" } }),
  });
  return request;
}

export async function fetchProjectConfig(ctx: ConfigContext, projectId: string) {
  const request = beginRequest(ctx.store, projectId);
  const { verificationRunId } = request;
  const res = await ctx.clef.call({
    op: ClefOp.PROJECT_CONFIG_GET,
    reqSchema: ProjectConfigGetRequestSchema,
    reqInit: { projectId, verificationRunId },
    resSchema: ProjectConfigResponseSchema,
  });
  const current = ctx.store.getState();
  if (
    current.projectConfigRequest !== request ||
    current.activeProjectId !== request.activeProjectId
  )
    return;
  if (res.projectId !== projectId) throw new Error("Unexpected project configuration");
  const config = mapProjectConfigResponse(res);
  if (
    config.verifiedCommit &&
    (!verificationRunId || config.verificationRunId !== verificationRunId)
  )
    throw new Error("Unexpected verification receipt");
  ctx.store.setState({ projectConfig: config });
}
