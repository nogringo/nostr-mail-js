import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NostrMailClient } from '../src/client.js';
import type { Email } from '../src/types.js';
import { startLocalRelay, type LocalRelay } from './local-relay.js';
import { createLocalUser, type LocalUser } from './local-user.js';
import { startStaticRelay, type StaticRelay } from './static-relay.js';

describe('Nostr Mail E2E - A relay that answers first with forged events', () => {
  let relay: LocalRelay;
  let forging: StaticRelay;
  let honest: StaticRelay;
  let alice: LocalUser;
  let client: NostrMailClient;

  beforeEach(async () => {
    relay = await startLocalRelay();
    alice = createLocalUser(relay);

    const sender = createLocalUser(relay);
    const senderClient = new NostrMailClient(sender.secretKey, sender.clientOptions);
    await senderClient.sendEmail({ to: alice.npub, subject: 'Hi', text: 'Hi', selfCopy: false });
    await senderClient.close();

    const events = relay.relay.getEvents();
    forging = await startStaticRelay(events.map((e) => ({ ...e, content: `${e.content}forged` })));
    honest = await startStaticRelay(events, 100);

    const relays = [forging.url, honest.url];
    client = new NostrMailClient(alice.secretKey, {
      bootstrapRelays: relays,
      defaultRelays: relays,
      defaultDmRelays: [],
      defaultBlossomServers: [],
    });
    relays.forEach((url) => client.addRelay(url));
  });

  afterEach(async () => {
    await client.close();
    await forging.stop();
    await honest.stop();
    await relay.stop();
  });

  it('lists the email of the honest relay', async () => {
    expect((await client.listEmails()).map((e) => e.subject)).toEqual(['Hi']);
  });

  it('receives the email of the honest relay', async () => {
    const received: Email[] = [];
    const stop = client.onEmail((email) => received.push(email));

    await vi.waitFor(() => expect(received.map((e) => e.subject)).toEqual(['Hi']));
    stop();
  });

  it('finds the relay list of the honest relay', async () => {
    expect(await client.getRecipientRelays(alice.npub)).toEqual([relay.url]);
  });
});
