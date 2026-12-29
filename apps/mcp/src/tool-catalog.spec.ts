import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { expect, it, vi } from 'vitest';
import { registerTools } from './tool-catalog';
import { TrackerClient } from './tracker-client';

it('propagates MCP cancellation to an in-flight vision request', async () => {
  const server = new McpServer({ name: 'test', version: '1' });
  const [client, transport] = InMemoryTransport.createLinkedPair();
  const tracker = new TrackerClient({ apiUrl: 'https://tracker.test/api/v1' });
  registerTools(
    server,
    [
      {
        name: 'recognizePhoto',
        method: 'POST',
        summary: 'Recognize a photo',
        path: '/ai/vision/recognize',
        parameters: [],
        body: { type: 'object' },
        bodyRequired: true,
        authenticated: true,
        responseTypes: ['application/json'],
      },
    ],
    tracker
  );
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    const signal = options?.signal;
    if (!signal) throw new Error('Expected cancellation signal');
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  try {
    await server.connect(transport);
    await client.start();
    await client.send({
      jsonrpc: '2.0',
      method: 'tools/call',
      id: 1,
      params: { name: 'recognizePhoto', arguments: { body: { contentType: 'book', imageBase64: 'AA==' } } },
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const signal = request.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    await client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    expect(request).toHaveBeenCalledOnce();
  } finally {
    request.mockRestore();
    await server.close();
  }
});
