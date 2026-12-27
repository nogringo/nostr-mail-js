import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';

export const REFUSAL = 'invalid: event too large';

export type RefusingRelay = {
  url: string;
  stop: () => Promise<void>;
};

/** A relay that holds no event and refuses all of those it gets. */
export async function startRefusingRelay(): Promise<RefusingRelay> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));

  server.on('connection', (socket) => {
    socket.on('message', (data) => {
      const [type, payload] = JSON.parse(data.toString());
      if (type === 'EVENT') socket.send(JSON.stringify(['OK', payload.id, false, REFUSAL]));
      if (type === 'REQ') socket.send(JSON.stringify(['EOSE', payload]));
    });
  });

  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    stop: () => new Promise((resolve) => {
      server.clients.forEach((socket) => socket.terminate());
      server.close(() => resolve());
    }),
  };
}
