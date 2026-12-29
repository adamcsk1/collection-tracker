import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { MAX_MESSAGE_BYTES } from './mcp-const';
import type { TrackerOperation } from './mcp-model';
import { registerTools } from './tool-catalog';
import { TrackerClient } from './tracker-client';

declare const TRACKER_OPERATIONS: TrackerOperation[];
declare const TRACKER_VERSION: string;

const client = new TrackerClient({
  apiUrl: process.env.CT_API_URL ?? 'http://localhost:4200/api/v1',
  accessTokenFile: process.env.CT_ACCESS_TOKEN_FILE,
  userTokenFile: process.env.CT_USER_TOKEN_FILE,
  secretDirectory: process.env.CT_SECRET_DIR,
});

serveStdio(
  () => {
    const server = new McpServer({ name: 'collection-tracker', version: TRACKER_VERSION });
    registerTools(server, TRACKER_OPERATIONS, client);
    return server;
  },
  { transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: MAX_MESSAGE_BYTES }) }
);
