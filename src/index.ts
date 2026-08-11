#!/usr/bin/env node

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createTranscriptServer } from './server.js';
import { TOOLS } from './tools/contracts.js';
import { YouTubeTranscriptExtractor } from './tools/handlers.js';

export { TOOLS, YouTubeTranscriptExtractor, createTranscriptServer };

class StdioTranscriptServer {
  private readonly server = createTranscriptServer();

  constructor() {
    process.on('SIGINT', async () => {
      await this.stop();
      process.exit(0);
    });
  }

  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }

  async stop(): Promise<void> {
    try {
      await this.server.close();
    } catch (error) {
      console.error('Error while stopping server:', error);
    }
  }
}

// Main execution
async function main() {
  const server = new StdioTranscriptServer();

  try {
    await server.start();
  } catch (error) {
    console.error('Server failed to start:', error);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error('Fatal server error:', error);
    process.exit(1);
  });
}
