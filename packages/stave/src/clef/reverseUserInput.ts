import {
  create,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  RpcResponseSchema,
  toArrayBuffer,
  toBinary,
  UserInputAnswerSchema,
  UserInputReplySchema,
  UserInputRequestSchema,
  type PendingUserInputPrompt,
} from "@solir/protocol";
import type { NativeModules } from "@solir/native-spec";

export interface UserInputReplyPayload {
  readonly dismissed: boolean;
  readonly answers: Readonly<Record<string, readonly string[]>>;
}

export type OnUserInputRequest = (
  prompt: PendingUserInputPrompt,
  respond: (reply: UserInputReplyPayload) => Promise<void>
) => boolean | void;

export async function dispatchReverseUserInput(
  native: NativeModules,
  reqId: string,
  payload: Uint8Array,
  onRequest?: OnUserInputRequest
): Promise<void> {
  const uiReq = fromBinary(UserInputRequestSchema, payload);
  const prompt: PendingUserInputPrompt = {
    requestId: uiReq.requestId,
    sessionId: uiReq.sessionId,
    runId: uiReq.runId,
    questions: uiReq.questions.map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      allowOther: q.allowOther,
      maskInput: q.maskInput,
      multiSelect: q.multiSelect,
      options: q.options.map((o) => ({ label: o.label, description: o.description })),
    })),
  };

  const sendReply = async (reply: UserInputReplyPayload): Promise<void> => {
    const answersMap: Record<string, ReturnType<typeof create<typeof UserInputAnswerSchema>>> = {};
    for (const [k, vals] of Object.entries(reply.answers)) {
      answersMap[k] = create(UserInputAnswerSchema, { answers: [...vals] });
    }
    const replyBytes = toBinary(
      UserInputReplySchema,
      create(UserInputReplySchema, {
        requestId: prompt.requestId,
        dismissed: reply.dismissed,
        answers: answersMap,
      })
    );
    const outFrame = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
      reqId,
      ok: true,
      payload: replyBytes,
    });
    await native.link.send(toArrayBuffer(outFrame));
  };

  if (onRequest && onRequest(prompt, sendReply) !== false) return;
  await sendReply({ dismissed: true, answers: {} });
}
