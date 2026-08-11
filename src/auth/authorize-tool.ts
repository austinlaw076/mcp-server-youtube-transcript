import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { ANALYZE_SCOPE, TRANSCRIPT_SCOPE } from './claims.js';

const TOOL_SCOPES: Record<string, string> = {
  get_transcript: TRANSCRIPT_SCOPE,
  get_video_info: TRANSCRIPT_SCOPE,
  analyze_video: ANALYZE_SCOPE,
};

export class InsufficientScopeError extends Error {
  readonly code = 'insufficient_scope';
  constructor(public readonly requiredScope: string) {
    super(`Missing required scope: ${requiredScope}`);
    this.name = 'InsufficientScopeError';
  }
}

export function requiredScopeForTool(toolName: string): string | undefined {
  return TOOL_SCOPES[toolName];
}

export function authorizeTool(toolName: string, authInfo: AuthInfo | undefined): void {
  const required = requiredScopeForTool(toolName);
  if (!required) return; // unknown tools become method errors later
  if (!authInfo) {
    // stdio mode has no OAuth context
    return;
  }
  if (!authInfo.scopes?.includes(required)) {
    throw new InsufficientScopeError(required);
  }
}
