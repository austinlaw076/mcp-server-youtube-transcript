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

  it('fails closed to the fixed production origin outside the explicit test-only switch', () => {
    expect(() => loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/',
      NODE_ENV: 'development',
      REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PUBLIC_ORIGIN: 'https://attacker.example',
    })).toThrow(/publicOrigin must be https:\/\/youtube.openvm067.space/);
    expect(() => loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/',
      NODE_ENV: 'test',
      REMOTE_MCP_PUBLIC_ORIGIN: 'https://test.example',
    })).toThrow(/publicOrigin must be https:\/\/youtube.openvm067.space/);
  });

  it('rejects localhost and keeps normal service execution in production mode', () => {
    expect(() => loadHttpConfig({ ...base, REMOTE_MCP_HOST: 'localhost' })).toThrow(/127.0.0.1/);
    expect(loadHttpConfig({ AUTH0_ISSUER: 'https://example.auth0.com/' }).production).toBe(true);
  });
});
