export const MCP_ALLOWED_CLAIM = 'https://youtube.openvm067.space/mcp_allowed';
export const TRANSCRIPT_SCOPE = 'transcript:read';
export const ANALYZE_SCOPE = 'video:analyze';
export const SUPPORTED_SCOPES = [TRANSCRIPT_SCOPE, ANALYZE_SCOPE] as const;

export function parseScopeClaim(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).flatMap((part) => part.split(/\s+/)).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/\s+/).filter(Boolean);
  }
  if (value === undefined) return [];
  throw new Error('invalid scope claim');
}
