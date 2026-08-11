import { describe, expect, it } from 'vitest';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { authorizeTool, InsufficientScopeError } from './authorize-tool.js';

const auth = (scopes: string[]): AuthInfo => ({
  token: 't',
  clientId: 'sub',
  scopes,
});

describe('authorizeTool scope matrix', () => {
  it('allows exact and combined scopes', () => {
    expect(() => authorizeTool('get_transcript', auth(['transcript:read']))).not.toThrow();
    expect(() => authorizeTool('get_video_info', auth(['transcript:read', 'video:analyze']))).not.toThrow();
    expect(() => authorizeTool('analyze_video', auth(['video:analyze']))).not.toThrow();
  });

  it('denies missing scopes', () => {
    expect(() => authorizeTool('analyze_video', auth(['transcript:read']))).toThrow(InsufficientScopeError);
    expect(() => authorizeTool('get_transcript', auth(['video:analyze']))).toThrow(InsufficientScopeError);
  });

  it('skips unknown tools (method error path)', () => {
    expect(() => authorizeTool('nope', auth([]))).not.toThrow();
  });

  it('skips auth in stdio mode when authInfo is absent', () => {
    expect(() => authorizeTool('get_transcript', undefined)).not.toThrow();
  });
});
