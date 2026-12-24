import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFetchImplementation } from 'nostr-tools/nip05';
import { NostrMailClient } from '../src/client.js';
import { startLocalRelay, type LocalRelay } from './local-relay.js';
import { createLocalUser, type LocalUser } from './local-user.js';

describe('Nostr Mail E2E - Bridge', () => {
  let relay: LocalRelay;
  let sender: LocalUser;
  let bridge: LocalUser;
  let client: NostrMailClient;
  let bridgeClient: NostrMailClient;
  let lookups: string[];

  beforeEach(async () => {
    relay = await startLocalRelay();
    sender = createLocalUser(relay);
    bridge = createLocalUser(relay);
    client = new NostrMailClient(sender.secretKey, sender.clientOptions);
    bridgeClient = new NostrMailClient(bridge.secretKey, bridge.clientOptions);

    lookups = [];
    useFetchImplementation(async (url: string) => {
      lookups.push(url);
      return url === 'https://bridge.test/.well-known/nostr.json?name=_smtp'
        ? Response.json({ names: { _smtp: bridge.pubkey } })
        : new Response(null, { status: 404 });
    });
  });

  afterEach(async () => {
    useFetchImplementation(fetch);
    await client.close();
    await bridgeClient.close();
    await relay.stop();
  });

  it('sends to an ordinary address through the bridge of the from domain', async () => {
    const from = `${sender.npub}@bridge.test`;

    await client.sendEmail({ from, to: 'bob@example.com', subject: 'Hi', text: 'Hi' });

    const [email] = await bridgeClient.listEmails();
    expect(email.from.address).toBe(from);
    expect(email.to).toEqual([{ address: 'bob@example.com' }]);
    expect(email.event.tags).toEqual(
      expect.arrayContaining([
        ['p', bridge.pubkey],
        ['from', from],
        ['mail-from', from],
        ['rcpt-to', 'bob@example.com'],
      ]),
    );
    expect(lookups.some((url) => url.includes('example.com'))).toBe(false);
  });

  it('rejects an ordinary address when no from is given', async () => {
    await expect(
      client.sendEmail({ to: 'bob@bridge.test', subject: 'Hi', text: 'Hi' }),
    ).rejects.toThrow('Set `from` to an address whose domain runs a bridge');
    expect(lookups).toEqual([]);
  });

  it('rejects an ordinary address when the from domain has no bridge', async () => {
    await expect(
      client.sendEmail({ from: 'alice@nobridge.test', to: 'bob@example.com', subject: 'Hi', text: 'Hi' }),
    ).rejects.toThrow('no bridge found at _smtp@nobridge.test');
  });

  it('sends directly to a nostr recipient, whatever the from domain', async () => {
    const recipient = createLocalUser(relay);
    const recipientClient = new NostrMailClient(recipient.secretKey, recipient.clientOptions);

    try {
      await client.sendEmail({ from: 'alice@nobridge.test', to: recipient.npub, subject: 'Hi', text: 'Hi' });

      const [email] = await recipientClient.listEmails();
      expect(email.from.address).toBe('alice@nobridge.test');
      expect(email.event.tags.some((t) => t[0] === 'mail-from' || t[0] === 'rcpt-to')).toBe(false);
      expect(lookups).toEqual([]);
    } finally {
      await recipientClient.close();
    }
  });

  it('finds the relays of the bridge for an ordinary address', async () => {
    const relays = await client.getRecipientRelays('bob@example.com', 'alice@bridge.test');

    expect(relays.map((url) => new URL(url).host)).toEqual([new URL(relay.url).host]);
  });
});
