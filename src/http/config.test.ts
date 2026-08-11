import { describe, expect, it } from 'vitest';
import { loadHttpConfig } from './config.js';

describe('loadHttpConfig', () => {
  const base = {
    AUTH0_ISSUER: 'https://example.auth0.com/',
    NODE_ENV: 'test',
    REMOTE_MCP_ALLOW_NONPROD: '1',
  };

  it('defaults host to 127.0.0.1 and normalizes issuer trailing slash', () => {
    const config = loadHttpConfig({
      ...base,
      AUTH0_ISSUER: 'https://example.auth0.com',
    });
    expect(config.host).toBe('127.0.0.1');
    expect(config.auth0Issuer).toBe('https://example.auth0.com/');
    expect(config.publicOrigin).toBe('https://youtube.openvm067.space');
    expect(config.auth0Audience).toBe('https://youtube.openvm067.space');
  });

  it('fails when issuer is absent', () => {
    expect(() => loadHttpConfig({ NODE_ENV: 'test', REMOTE_MCP_ALLOW_NONPROD: '1' })).toThrow(
      /Invalid Remote MCP configuration|Required/
    );
  });

  it('rejects wildcard bind addresses', () => {
    expect(() =>
      loadHttpConfig({
        ...base,
        REMOTE_MCP_HOST: '0.0.0.0',
      })
    ).toThrow(/loopback/);
  });
});
