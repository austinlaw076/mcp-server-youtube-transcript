import { describe, expect, it } from 'vitest';
import { loadHttpConfig } from './config.js';

describe('loadHttpConfig', () => {
  const base = {
    MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
    NODE_ENV: 'test',
    REMOTE_MCP_ALLOW_NONPROD: '1',
  };

  it('defaults host to 127.0.0.1 without Auth0 configuration', () => {
    const config = loadHttpConfig({
      ...base,
    });
    expect(config.host).toBe('127.0.0.1');
    expect(config.publicOrigin).toBe('https://youtube.openvm067.space');
    expect(config.proxyBearerToken).toBe('test-proxy-token');
  });

  it('fails closed when the proxy bearer token is absent', () => {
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

  it('fails closed to the fixed production origin outside the explicit test-only switch', () => {
    expect(() => loadHttpConfig({
      MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
      NODE_ENV: 'development',
      REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PUBLIC_ORIGIN: 'https://attacker.example',
    })).toThrow(/publicOrigin must be https:\/\/youtube.openvm067.space/);
    expect(() => loadHttpConfig({
      MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
      NODE_ENV: 'test',
      REMOTE_MCP_PUBLIC_ORIGIN: 'https://test.example',
    })).toThrow(/publicOrigin must be https:\/\/youtube.openvm067.space/);
  });

  it('rejects localhost and keeps normal service execution in production mode', () => {
    expect(() => loadHttpConfig({ ...base, REMOTE_MCP_HOST: 'localhost' })).toThrow(/127.0.0.1/);
    expect(loadHttpConfig({ MCP_PROXY_BEARER_TOKEN: 'production-token' }).production).toBe(true);
  });
});
