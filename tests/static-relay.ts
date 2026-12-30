import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { matchFilter, type Filter } from 'nostr-tools/filter';
import type { NostrEvent } from 'nostr-tools/core';
import { WebSocketServer } from 'ws';

export type StaticRelay = {
  url: string;
  stop: () => Promise<void>;
};

/** A relay that serves fixed events without checking them, so they can be forged. */
export async function startStaticRelay(events: NostrEvent[], delayMs = 0): Promise<StaticRelay> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));

  server.on('connection', (socket) => {
    socket.on('message', async (data) => {
      const [type, subscription, ...filters] = JSON.parse(data.toString());
      if (type !== 'REQ') return;

      await sleep(delayMs);
      events
        .filter((event) => filters.some((filter: Filter) => matchFilter(filter, event)))
        .forEach((event) => socket.send(JSON.stringify(['EVENT', subscription, event])));
      socket.send(JSON.stringify(['EOSE', subscription]));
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
