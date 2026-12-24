import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFetchImplementation } from 'nostr-tools/nip05';
import { NostrMailClient } from '../src/client.js';
import type { Email } from '../src/types.js';
import { startLocalBlossom, type LocalBlossom } from './local-blossom.js';
import { startLocalRelay, type LocalRelay } from './local-relay.js';
import { createLocalUser, type LocalUser } from './local-user.js';

const tagValues = (email: Email, name: string) =>
  email.event.tags.filter((t) => t[0] === name).map((t) => t[1]);

describe('Nostr Mail E2E - Several recipients', () => {
  let relay: LocalRelay;
  let blossom: LocalBlossom;
  let users: Record<'sender' | 'alice' | 'bob' | 'bridge', LocalUser>;
  let clients: Record<keyof typeof users, NostrMailClient>;
  let lookups: string[];

  beforeEach(async () => {
    relay = await startLocalRelay();
    blossom = await startLocalBlossom();
    const user = () => createLocalUser(relay, blossom);
    const client = (u: LocalUser) => new NostrMailClient(u.secretKey, u.clientOptions);
    users = { sender: user(), alice: user(), bob: user(), bridge: user() };
    clients = {
      sender: client(users.sender),
      alice: client(users.alice),
      bob: client(users.bob),
      bridge: client(users.bridge),
    };

    lookups = [];
    useFetchImplementation(async (url: string) => {
      lookups.push(url);
      return url === 'https://bridge.test/.well-known/nostr.json?name=_smtp'
        ? Response.json({ names: { _smtp: users.bridge.pubkey } })
        : new Response(null, { status: 404 });
    });
  });

  afterEach(async () => {
    useFetchImplementation(fetch);
    await Promise.all(Object.values(clients).map((c) => c.close()));
    await relay.stop();
    await blossom.stop();
  });

  it('delivers to every nostr recipient, all named in the To header', async () => {
    const { alice, bob } = users;

    await clients.sender.sendEmail({ to: [alice.npub, bob.npub], subject: 'Hi', text: 'Hi' });

    for (const name of ['alice', 'bob'] as const) {
      const emails = await clients[name].listEmails();
      expect(emails).toHaveLength(1);
      expect(emails[0].to).toEqual([
        { address: `${alice.npub}@nostr` },
        { address: `${bob.npub}@nostr` },
      ]);
      expect(tagValues(emails[0], 'p')).toEqual([users[name].pubkey]);
    }

    const copies = await clients.sender.listEmails();
    expect(copies).toHaveLength(1);
    expect(tagValues(copies[0], 'p')).toEqual([alice.pubkey, bob.pubkey]);
  });

  it.each([
    ['nostr first', (npub: string) => [npub, 'carol@example.com', 'dave@example.com']],
    ['ordinary first', (npub: string) => ['carol@example.com', npub, 'dave@example.com']],
  ])('splits a mixed list between nostr and the bridge, %s', async (_, to) => {
    const from = 'sender@bridge.test';

    await clients.sender.sendEmail({ from, to: to(users.alice.npub), subject: 'Hi', text: 'Hi' });

    const received = await clients.alice.listEmails();
    expect(received).toHaveLength(1);
    expect(tagValues(received[0], 'mail-from')).toEqual([]);
    expect(tagValues(received[0], 'rcpt-to')).toEqual([]);

    const bridged = await clients.bridge.listEmails();
    expect(bridged).toHaveLength(1);
    expect(tagValues(bridged[0], 'mail-from')).toEqual([from]);
    expect(tagValues(bridged[0], 'rcpt-to')).toEqual(['carol@example.com', 'dave@example.com']);
    expect(lookups).toHaveLength(1);
  });

  it('sends one gift wrap to a recipient listed twice', async () => {
    const { npub, pubkey } = users.alice;

    await clients.sender.sendEmail({ to: [npub, pubkey, `${npub}@nostr`], subject: 'Hi', text: 'Hi' });

    expect(await clients.alice.listEmails()).toHaveLength(1);
  });

  it('keeps a single copy when the sender is also a recipient', async () => {
    const { sender, alice } = users;

    await clients.sender.sendEmail({ to: [alice.npub, sender.npub], subject: 'Hi', text: 'Hi' });

    expect(await clients.sender.listEmails()).toHaveLength(1);
    expect(await clients.alice.listEmails()).toHaveLength(1);
  });

  it('delivers to the sender as a recipient without a self copy', async () => {
    await clients.sender.sendEmail({ to: users.sender.npub, subject: 'Hi', text: 'Hi', selfCopy: false });

    expect(await clients.sender.listEmails()).toHaveLength(1);
  });

  it('shares one blob between the recipients of a large email', async () => {
    const { alice, bob } = users;
    const text = 'A'.repeat(120 * 1024);

    await clients.sender.sendEmail({ to: [alice.npub, bob.npub], subject: 'Large', text });

    const [toAlice] = await clients.alice.listEmails();
    const [toBob] = await clients.bob.listEmails();
    expect(toAlice.text?.trim()).toBe(text);
    expect(toBob.text?.trim()).toBe(text);
    expect(tagValues(toAlice, 'x')).toHaveLength(1);
    expect(tagValues(toBob, 'x')).toEqual(tagValues(toAlice, 'x'));
  });

  it.each([
    ['an unknown recipient', 'not-an-address', 'Could not resolve recipient: not-an-address'],
    ['an ordinary address without a bridge', 'carol@example.com', 'Cannot send to carol@example.com'],
  ])('sends nothing when the list has %s', async (_, address, message) => {
    await expect(
      clients.sender.sendEmail({ to: [users.alice.npub, address], subject: 'Hi', text: 'Hi' }),
    ).rejects.toThrow(message);

    expect(await clients.alice.listEmails()).toEqual([]);
    expect(await clients.sender.listEmails()).toEqual([]);
  });

  it('rejects an empty list', async () => {
    await expect(
      clients.sender.sendEmail({ to: [], subject: 'Hi', text: 'Hi' }),
    ).rejects.toThrow('No recipients provided');
  });
});
