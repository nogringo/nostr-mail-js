import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFetchImplementation } from 'nostr-tools/nip05';
import * as nip19 from 'nostr-tools/nip19';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { NostrMailClient, type NostrMailClientOptions } from '../src/client.js';
import { EmailDeliveryError, PublishError } from '../src/errors.js';
import type { Email } from '../src/types.js';
import { startLocalBlossom, type LocalBlossom } from './local-blossom.js';
import { startLocalRelay, type LocalRelay } from './local-relay.js';
import { createLocalUser, type LocalUser } from './local-user.js';
import { REFUSAL, startRefusingRelay, type RefusingRelay } from './refusing-relay.js';

const DEAD_RELAY = 'ws://127.0.0.1:1/';

describe('Nostr Mail E2E - Relays that refuse the email', () => {
  let relay: LocalRelay;
  let refusing: RefusingRelay;
  let sender: LocalUser;
  let alice: LocalUser;
  let clients: NostrMailClient[];

  /** Has no relay list, so its emails go to the default DM relays of the sender. */
  const stranger = getPublicKey(generateSecretKey());
  const strangerNpub = nip19.npubEncode(stranger);

  const clientFor = (user: LocalUser, options: NostrMailClientOptions = {}) => {
    const client = new NostrMailClient(user.secretKey, { ...user.clientOptions, ...options });
    clients.push(client);
    return client;
  };

  const deliveryError = async (sending: Promise<void>) => {
    const error = await sending.then(() => undefined, (e) => e);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    return error as EmailDeliveryError;
  };

  beforeEach(async () => {
    clients = [];
    relay = await startLocalRelay();
    refusing = await startRefusingRelay();
    sender = createLocalUser(relay);
    alice = createLocalUser(relay);
  });

  afterEach(async () => {
    useFetchImplementation(fetch);
    await Promise.all(clients.map((c) => c.close()));
    await relay.stop();
    await refusing.stop();
  });

  it('rejects with the reason of each relay, and keeps no copy', async () => {
    const client = clientFor(sender, { defaultDmRelays: [refusing.url, DEAD_RELAY] });

    const error = await deliveryError(client.sendEmail({ to: strangerNpub, subject: 'Hi', text: 'Hi' }));

    expect(error.failures).toEqual([{
      to: [strangerNpub],
      refusals: [
        { url: refusing.url, reason: REFUSAL },
        { url: DEAD_RELAY, reason: expect.stringMatching(/^connection failure: /) },
      ],
    }]);
    expect(error.message).toContain(`No relay accepted the email for ${strangerNpub}: ${refusing.url} (${REFUSAL})`);
    expect(await client.listEmails()).toEqual([]);
  });

  it('rejects when every relay is down', async () => {
    const client = clientFor(sender, { defaultDmRelays: [DEAD_RELAY] });

    await deliveryError(client.sendEmail({ to: strangerNpub, subject: 'Hi', text: 'Hi' }));
  });

  it('resolves when one relay accepts', async () => {
    const client = clientFor(sender, { defaultDmRelays: [refusing.url, DEAD_RELAY, relay.url] });

    await client.sendEmail({ to: strangerNpub, subject: 'Hi', text: 'Hi', selfCopy: false });

    const wraps = relay.relay.getEvents().filter((e) => e.kind === 1059);
    expect(wraps.map((e) => e.tags)).toEqual([[['p', stranger]]]);
  });

  it('names only the recipients that did not get it', async () => {
    const client = clientFor(sender, { defaultDmRelays: [refusing.url] });

    const error = await deliveryError(
      client.sendEmail({ to: [strangerNpub, alice.npub], subject: 'Hi', text: 'Hi' }),
    );

    expect(error.failures.map((f) => f.to)).toEqual([[strangerNpub]]);
    expect(await clientFor(alice).listEmails()).toHaveLength(1);
    expect(await client.listEmails()).toHaveLength(1);
  });

  it('names the ordinary addresses when the bridge did not get it', async () => {
    useFetchImplementation(async () => Response.json({ names: { _smtp: stranger } }));
    const client = clientFor(sender, { defaultDmRelays: [refusing.url] });
    const to = ['carol@example.com', 'dave@example.com'];

    const error = await deliveryError(
      client.sendEmail({ from: 'sender@bridge.test', to, subject: 'Hi', text: 'Hi' }),
    );

    expect(error.failures.map((f) => f.to)).toEqual([to]);
  });

  it('resolves when only the copy to the sender is refused', async () => {
    const client = clientFor(sender);
    client.addRelay(refusing.url);

    await client.sendEmail({ to: alice.npub, subject: 'Hi', text: 'Hi' });

    const wraps = relay.relay.getEvents().filter((e) => e.kind === 1059);
    expect(wraps.map((e) => e.tags)).toEqual([[['p', alice.pubkey]]]);
  });
});

describe('Nostr Mail E2E - Relays that refuse a label or a deletion', () => {
  let relay: LocalRelay;
  let blossom: LocalBlossom;
  let refusing: RefusingRelay;
  let user: LocalUser;
  let email: Email;
  let clients: NostrMailClient[];

  const clientOn = (...relays: string[]) => {
    const client = new NostrMailClient(user.secretKey, user.clientOptions);
    relays.forEach((url) => client.addRelay(url));
    clients.push(client);
    return client;
  };

  const blobDeletions = (fetchSpy: { mock: { calls: Parameters<typeof fetch>[] } }) =>
    fetchSpy.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => String(url));

  beforeEach(async () => {
    clients = [];
    relay = await startLocalRelay();
    blossom = await startLocalBlossom();
    refusing = await startRefusingRelay();
    user = createLocalUser(relay, blossom);

    const client = clientOn(relay.url);
    await client.sendEmail({ to: user.npub, subject: 'Large', text: 'A'.repeat(40 * 1024) });
    [email] = await client.listEmails();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(clients.map((c) => c.close()));
    await relay.stop();
    await blossom.stop();
    await refusing.stop();
  });

  it.each<[string, string, (client: NostrMailClient) => Promise<void>]>([
    ['addLabel', 'the label', (client) => client.addLabel(email.id, 'state:read')],
    ['deleteEmail', 'the deletion', (client) => client.deleteEmail(email)],
    ['deleteEvent', 'the deletion', (client) => client.deleteEvent(email.giftWrapId!, '', 1059)],
  ])('%s rejects with the reason of each relay', async (_, subject, call) => {
    const error = await call(clientOn(refusing.url, DEAD_RELAY)).then(() => undefined, (e) => e);

    expect(error).toBeInstanceOf(PublishError);
    expect(error.refusals).toEqual([
      { url: refusing.url, reason: REFUSAL },
      { url: DEAD_RELAY, reason: expect.stringMatching(/^connection failure: /) },
    ]);
    expect(error.message).toContain(`No relay accepted ${subject}: ${refusing.url} (${REFUSAL})`);
  });

  it('resolves when one relay accepts', async () => {
    const client = clientOn(refusing.url, DEAD_RELAY, relay.url);

    await client.addLabel(email.id, 'folder:done');
    expect((await client.listEmails())[0].folder).toBe('done');

    await client.deleteEvent(email.giftWrapId!, '', 1059);
    expect(await client.listEmails()).toEqual([]);
  });

  it('deletes the blob only once a relay accepted the deletion', async () => {
    const hash = email.event.tags.find((t) => t[0] === 'x')![1];
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(clientOn(refusing.url).deleteEmail(email)).rejects.toThrow(PublishError);
    expect(blobDeletions(fetchSpy)).toEqual([]);

    await clientOn(relay.url).deleteEmail(email);
    expect(blobDeletions(fetchSpy)).toEqual([expect.stringContaining(hash)]);
  });
});
