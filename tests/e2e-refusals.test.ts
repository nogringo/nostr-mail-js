import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFetchImplementation } from 'nostr-tools/nip05';
import * as nip19 from 'nostr-tools/nip19';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { NostrMailClient, type NostrMailClientOptions } from '../src/client.js';
import { EmailDeliveryError } from '../src/errors.js';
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
