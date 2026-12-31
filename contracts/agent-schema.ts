import Ajv from "ajv";
import specification from "./agent.openapi.json" with { type: "json" };

const ajv = new Ajv();
const schemas = specification.components.schemas;

export const questionLimit = schemas.TurnInput.properties.text.maxLength;
export type AgentSession = { sessionId: string; greeting?: string };
export const isSessionCreated = ajv.compile<AgentSession>(
  schemas.SessionCreated,
);
export const isSessionId = ajv.compile<string>(
  schemas.SessionCreated.properties.sessionId,
);
export const isTurnInput = ajv.compile<{ text: string }>(schemas.TurnInput);
export const isTurnReply = ajv.compile<{ text: string }>(schemas.TurnReply);
export const isAgentProblem = ajv.compile<{ code: string; message: string }>(
  schemas.AgentProblem,
);

export const replyLimit = schemas.TurnReply.properties.text.maxLength;
export const isTurnEvent = ajv.compile<
  { type: "delta"; text: string } | { type: "done" }
>(schemas.TurnEvent);
