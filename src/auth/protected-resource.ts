import type { HttpConfig } from '../http/config.js';
import { SUPPORTED_SCOPES } from './claims.js';

export function buildProtectedResourceMetadata(config: HttpConfig) {
  return {
    resource: config.publicOrigin,
    authorization_servers: [config.auth0Issuer.replace(/\/$/, '')],
    scopes_supported: [...SUPPORTED_SCOPES],
    bearer_methods_supported: ['header'],
    resource_documentation: `${config.publicOrigin}/mcp`,
  };
}

export function unauthorizedWwwAuthenticate(config: HttpConfig, error?: string): string {
  const metadataUrl = `${config.publicOrigin}/.well-known/oauth-protected-resource`;
  const parts = [
    'Bearer realm="mcp"',
    `resource_metadata="${metadataUrl}"`,
  ];
  if (error) parts.push(`error="${error}"`);
  return parts.join(', ');
}
