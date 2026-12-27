import {
  finalizeEvent,
  getPublicKey,
} from 'nostr-tools/pure';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import type { NostrEvent } from 'nostr-tools/core';
import { Filter } from 'nostr-tools/filter';
import { normalizeURL } from 'nostr-tools/utils';
import * as nip19 from 'nostr-tools/nip19';
import * as nip05 from 'nostr-tools/nip05';
import {
  createRumor,
  wrapEvent,
  unwrapEvent,
} from 'nostr-tools/nip59';
import { EmailParser } from './parser.js';
import { EmailComposer } from './composer.js';
import { buildEmailRumor, type EmailRecipient, type EmailRumor } from './email-rumor.js';
import { Email, SendEmailOptions } from './types.js';
import { EmailDeliveryError, PublishError, type DeliveryFailure, type RelayRefusal } from './errors.js';
import { encryptAESGCM, decryptAESGCM, createBlossomClient } from './blossom.js';
import { resolveNostrPubkey } from './address.js';
import { BOOTSTRAP_RELAYS, DEFAULT_RELAYS, DEFAULT_BLOSSOM_SERVERS, DEFAULT_DM_RELAYS, BLOSSOM_THRESHOLD } from './constants.js';

export interface NostrMailClientOptions {
  bootstrapRelays?: string[];
  defaultRelays?: string[];
  defaultDmRelays?: string[];
  defaultBlossomServers?: string[];
}

/**
 * Automatically handle Node.js environment for WebSocket support.
 */
if (typeof process !== 'undefined' && process.versions && process.versions.node) {
  try {
    const { default: WebSocket } = await import('ws');
    useWebSocketImplementation(WebSocket);
  } catch (e) {
    // ws not installed, user must call useWebSocketImplementation manually if in Node
  }
}

export class NostrMailClient {
  public pool: SimplePool;
  public parser: EmailParser;
  public composer: EmailComposer;
  private relays: string[];
  private bootstrapRelays: string[];
  private defaultRelays: string[];
  private defaultDmRelays: string[];
  private defaultBlossomServers: string[];
  private secretKey: Uint8Array;
  public pubkey: string;
  private relaysInitialized: boolean = false;

  constructor(secretKey: Uint8Array, relaysOrOptions: string[] | NostrMailClientOptions = [], defaultBlossomServers: string[] = []) {
    const options: NostrMailClientOptions = Array.isArray(relaysOrOptions) ? {} : relaysOrOptions;
    const initialRelays = Array.isArray(relaysOrOptions) ? relaysOrOptions : [];
    const hasDefaultBlossomServersOption = Object.prototype.hasOwnProperty.call(options, 'defaultBlossomServers');

    this.secretKey = secretKey;
    this.pubkey = getPublicKey(secretKey);
    this.relays = [...initialRelays];
    this.bootstrapRelays = options.bootstrapRelays ? [...options.bootstrapRelays] : [...BOOTSTRAP_RELAYS];
    this.defaultRelays = options.defaultRelays ? [...options.defaultRelays] : [...DEFAULT_RELAYS];
    this.defaultDmRelays = options.defaultDmRelays ? [...options.defaultDmRelays] : [...DEFAULT_DM_RELAYS];
    this.defaultBlossomServers = hasDefaultBlossomServersOption
      ? [...(options.defaultBlossomServers || [])]
      : (defaultBlossomServers.length > 0 ? [...defaultBlossomServers] : [...DEFAULT_BLOSSOM_SERVERS]);
    this.pool = new SimplePool({
      enablePing: true,
      enableReconnect: true,
    });
    this.pool.automaticallyAuth = () => async (authEvent: any) => {
      return finalizeEvent(authEvent, this.secretKey);
    };
    this.parser = new EmailParser();
    this.composer = new EmailComposer();

    if (this.relays.length > 0) {
      this.relaysInitialized = true;
    }
  }

  private getAuthParams() {
    return {
      onauth: async (authEvent: any) => {
        return finalizeEvent(authEvent, this.secretKey);
      }
    };
  }

  /**
   * Add a relay to the client.
   */
  addRelay(url: string) {
    if (!this.relays.includes(url)) {
      this.relays.push(url);
      this.relaysInitialized = true;
    }
  }

  /**
   * Remove a relay from the client.
   */
  removeRelay(url: string) {
    this.relays = this.relays.filter(r => r !== url);
  }

  /**
   * Automatically discover relays if none are provided.
   */
  private async ensureRelays() {
    if (this.relaysInitialized && this.relays.length > 0) {
      return;
    }

    if (this.relays.length === 0) {
      // Try to find NIP-65 relays for this pubkey
      try {
        const relayEvents = await this.pool.querySync(this.bootstrapRelays, {
          kinds: [10002],
          authors: [this.pubkey]
        });

        if (relayEvents.length > 0) {
          const lastEvent = relayEvents.sort((a, b) => b.created_at - a.created_at)[0];
          this.relays = lastEvent.tags
            .filter(t => t[0] === 'r')
            .map(t => t[1]);
        }
      } catch (e) {
        // Fallback to defaults if lookup fails
      }

      if (this.relays.length === 0) {
        this.relays = [...this.defaultRelays];
      }
    }

    this.relaysInitialized = true;
  }

  private defaultFromAddress(): string {
    return `${nip19.npubEncode(this.pubkey)}@nostr`;
  }

  /**
   * Send an email to Nostr users and email addresses.
   * Email addresses are reached through the bridge of the `from` domain.
   * Nothing is sent when one of the recipients cannot be resolved.
   * Rejects with an EmailDeliveryError when no relay accepted the email for a recipient.
   */
  async sendEmail(options: SendEmailOptions): Promise<void> {
    await this.ensureRelays();
    const fromAddress = options.from ?? this.defaultFromAddress();

    // Use provided MIME or compose a new one
    const mime = options.mime || this.composer.composeMime(options, fromAddress);

    const recipients = await this.resolveRecipients(options.to, fromAddress);

    const createdAt = Math.floor(Date.now() / 1000);
    const rumorFor = (...to: EmailRecipient[]) =>
      buildEmailRumor({ options, fromAddress, recipients: to, mime, createdAt });

    // The self copy lists every recipient, so it is the largest rumor.
    const selfRumor = rumorFor(...recipients);
    const outgoing = recipients.map(recipient => ({
      pubkey: recipient.pubkey,
      to: recipient.rcptTo ?? [nip19.npubEncode(recipient.pubkey)],
      rumor: rumorFor(recipient),
    }));

    // Measured with the `id` and `pubkey` that wrapEvent adds before encrypting.
    const encoder = new TextEncoder();
    const jsonBytes = encoder.encode(JSON.stringify(createRumor(selfRumor, this.secretKey))).length;

    if (jsonBytes >= BLOSSOM_THRESHOLD) {
      const blossomServers = await this.getBlossomServersForPubkey(this.pubkey);
      if (blossomServers.length > 0) {
        const mimeBytes = encoder.encode(mime);
        const { encrypted, key, nonce, hash } = await encryptAESGCM(mimeBytes);

        let uploadSuccessful = false;
        const uploadErrors: string[] = [];

        await Promise.all(blossomServers.map(async (server) => {
          try {
            const blossom = createBlossomClient(server, this.secretKey);
            await blossom.uploadBlob(new Blob([encrypted as any]), 'application/octet-stream');
            uploadSuccessful = true;
          } catch (e: any) {
            uploadErrors.push(`${server}: ${e.message}`);
          }
        }));

        if (!uploadSuccessful) {
          throw new Error(`Failed to upload email to any Blossom server. Errors: ${uploadErrors.join(', ')}`);
        }

        for (const rumor of [selfRumor, ...outgoing.map(o => o.rumor)]) {
          rumor.content = '';
          rumor.tags.push(['encryption-algorithm', 'aes-gcm']);
          rumor.tags.push(['decryption-key', key]);
          rumor.tags.push(['decryption-nonce', nonce]);
          rumor.tags.push(['x', hash]);
        }
      }
    }

    // Also send a copy to ourselves if enabled (Sent folder / local copy)
    // Default to true as per NIP-17 usage
    const shouldCopy = options.selfCopy !== false;

    const failures: DeliveryFailure[] = [];
    await Promise.all(outgoing.map(async ({ pubkey, to, rumor }) => {
      // MAXIMIZE DELIVERABILITY: Discover recipient relays
      const relays = await this.getRecipientRelays(pubkey);
      const { accepted, refusals } = shouldCopy && pubkey === this.pubkey
        ? await this.publishGiftWrap(selfRumor, pubkey, [...relays, ...this.relays])
        : await this.publishGiftWrap(rumor, pubkey, relays);
      if (!accepted) failures.push({ to, refusals });
    }));

    // Sent last, so that an email nobody got does not show up as sent.
    const delivered = failures.length < outgoing.length;
    if (shouldCopy && delivered && !recipients.some(r => r.pubkey === this.pubkey)) {
      await this.publishGiftWrap(selfRumor, this.pubkey, this.relays);
    }

    if (failures.length > 0) {
      throw new EmailDeliveryError(failures);
    }
  }

  /**
   * Gift wrap a rumor for privacy (NIP-59) and publish it.
   */
  private publishGiftWrap(rumor: EmailRumor, pubkey: string, relays: string[]) {
    return this.publish(wrapEvent(rumor, this.secretKey, pubkey), relays);
  }

  /**
   * Publish an event. One relay is enough for it to be accepted.
   */
  private async publish(
    event: NostrEvent,
    relays: string[],
  ): Promise<{ accepted: boolean; refusals: RelayRefusal[] }> {
    const urls = Array.from(new Set(relays.map(normalizeURL)));
    const results = await Promise.allSettled(this.pool.publish(urls, event, this.getAuthParams()));
    const refusals = results.flatMap((result, i) => {
      const reason = refusalReason(result);
      return reason === undefined ? [] : [{ url: urls[i], reason }];
    });
    return { accepted: refusals.length < urls.length, refusals };
  }

  private async publishToOwnRelays(event: NostrEvent, subject: string): Promise<void> {
    const { accepted, refusals } = await this.publish(event, this.relays);
    if (!accepted) throw new PublishError(subject, refusals);
  }

  /**
   * Get the list of relays where an email will be sent for a given recipient.
   * Priority: 
   * 1. NIP-17 DM Relays (Kind 10050) - found by querying bootstrap + user's write relays
   * 2. NIP-65 Relays (Kind 10002) - filtered for read
   * 3. Default DM relays
   * 4. Default relays
   *
   * For an email address, these are the relays of the bridge of the `from` domain.
   */
  async getRecipientRelays(to: string, from: string = this.defaultFromAddress()): Promise<string[]> {
    await this.ensureRelays();

    const [recipient] = await this.resolveRecipients(to, from);

    let nip65ReadRelays: string[] = [];
    let nip65WriteRelays: string[] = [];

    try {
      // Step 1: Find NIP-65 (Kind 10002) to know where the user publishes their info
      const nip65Events = await this.pool.querySync(this.bootstrapRelays, {
        kinds: [10002],
        authors: [recipient.pubkey]
      });

      if (nip65Events.length > 0) {
        const lastEvent = nip65Events.sort((a, b) => b.created_at - a.created_at)[0];
        lastEvent.tags.filter(t => t[0] === 'r').forEach(t => {
          const url = normalizeURL(t[1]);
          const marker = t[2];
          if (!marker || marker === 'read') nip65ReadRelays.push(url);
          if (!marker || marker === 'write') nip65WriteRelays.push(url);
        });
      }

      // Step 2: Query NIP-17 DM Relays (Kind 10050)
      // We query bootstrap relays AND the user's specific write relays for maximum reliability
      const discoveryRelays = Array.from(new Set([...this.bootstrapRelays, ...nip65WriteRelays]));
      const dmRelayEvents = await this.pool.querySync(discoveryRelays, {
        kinds: [10050],
        authors: [recipient.pubkey]
      });

      if (dmRelayEvents.length > 0) {
        const lastEvent = dmRelayEvents.sort((a, b) => b.created_at - a.created_at)[0];
        const relays = lastEvent.tags
          .filter(t => t[0] === 'relay')
          .map(t => normalizeURL(t[1]));
        
        if (relays.length > 0) return Array.from(new Set(relays));
      }

      // Step 3: Fallback to NIP-65 read relays
      if (nip65ReadRelays.length > 0) {
        return Array.from(new Set(nip65ReadRelays));
      }

    } catch (e) {
      // Ignore discovery errors
    }

    // Final fallback to defaults
    const fallbackRelays = new Set<string>();
    this.defaultDmRelays.forEach(url => fallbackRelays.add(normalizeURL(url)));
    if (fallbackRelays.size === 0) {
      this.defaultRelays.forEach(url => fallbackRelays.add(normalizeURL(url)));
    }

    return Array.from(fallbackRelays);
  }

  private async getBlossomServersForPubkey(pubkey: string): Promise<string[]> {
    const discoveryRelays = Array.from(new Set([...this.bootstrapRelays, ...this.relays]));

    if (discoveryRelays.length > 0) {
      try {
        const serverEvents = await this.pool.querySync(discoveryRelays, {
          kinds: [10063],
          authors: [pubkey],
        });

        if (serverEvents.length > 0) {
          const lastEvent = serverEvents.sort((a, b) => b.created_at - a.created_at)[0];
          const servers = lastEvent.tags
            .filter(t => t[0] === 'server')
            .map(t => t[1])
            .filter(Boolean);

          if (servers.length > 0) return Array.from(new Set(servers));
        }
      } catch (e) {
        // Fallback to configured servers if discovery fails
      }
    }

    return [...this.defaultBlossomServers];
  }


  /**
   * Parse a Gift Wrap event into an Email object.
   * Handles NIP-59 unwrapping, Blossom content resolution and parsing.
   */
  async fromGiftWrap(giftWrap: any, skipLabels: boolean = false): Promise<Email | null> {
    try {
      const unwrapped = unwrapEvent(giftWrap, this.secretKey);
      if (unwrapped.kind !== 1301) {
        return null;
      }

      const fullEvent = await this.ensureMimeContent(unwrapped as any);
      const labels = skipLabels ? [] : await this.getLabelsForEvent(unwrapped.id);

      return await this.parser.parse(unwrapped as any, labels, fullEvent.content, giftWrap.id);
    } catch (e) {
      return null;
    }
  }

  /**
   * Listen for incoming emails in real-time.
   */
  onEmail(callback: (email: Email) => void) {
    let sub: { close: () => void } | undefined;
    let closed = false;

    this.ensureRelays().then(() => {
      if (closed) return;

      const filter: Filter = {
        kinds: [1059], // Gift wraps
        '#p': [this.pubkey],
      };

      sub = this.pool.subscribeMany(this.relays, filter, {
        ...this.getAuthParams(),
        onevent: async (wrappedEvent) => {
          const email = await this.fromGiftWrap(wrappedEvent);
          if (email) callback(email);
        }
      });
    });

    return () => {
      closed = true;
      if (sub) sub.close();
    };
  }

  /**
   * List emails from inbox.
   */
  async listEmails(): Promise<Email[]> {
    await this.ensureRelays();

    const emailFilter: Filter = {
      kinds: [1059],
      '#p': [this.pubkey],
      limit: 100,
    };

    const deletionFilter: Filter = {
      kinds: [5],
      authors: [this.pubkey],
      '#k': ['1059'],
      limit: 100,
    };

    let allEvents: any[] = [];
    try {
      const [receivedEvents, deletionEvents] = await Promise.all([
        this.pool.querySync(this.relays, emailFilter),
        this.pool.querySync(this.relays, deletionFilter)
      ]);
      allEvents = [...receivedEvents, ...deletionEvents];
    } catch (e) {
      // Ignore individual relay errors
    }

    const deletedIds = new Set<string>();
    const wrappedEvents: any[] = [];

    for (const ev of allEvents) {
      if (ev.kind === 5) {
        ev.tags.filter((t: string[]) => t[0] === 'e').forEach((t: string[]) => deletedIds.add(t[1]));
      } else if (ev.kind === 1059) {
        wrappedEvents.push(ev);
      }
    }

    const emails: Email[] = [];
    for (const wrapped of wrappedEvents) {
      if (deletedIds.has(wrapped.id)) continue;
      const email = await this.fromGiftWrap(wrapped);
      if (email) emails.push(email);
    }

    return emails.sort((a, b) => b.date.getTime() - a.date.getTime());
  }

  /**
   * Ensure the event has its MIME content (download from Blossom if needed).
   */
  public async ensureMimeContent(event: any): Promise<any> {
    if (event.content) return event;

    const xTag = event.tags.find((t: any[]) => t[0] === 'x');
    const keyTag = event.tags.find((t: any[]) => t[0] === 'decryption-key');
    const nonceTag = event.tags.find((t: any[]) => t[0] === 'decryption-nonce');

    if (xTag && keyTag && nonceTag) {
      const hash = xTag[1];
      const blossomServers = await this.getBlossomServersForPubkey(event.pubkey);

      for (const server of blossomServers) {
        try {
          const blossom = createBlossomClient(server, this.secretKey);
          const arrayBuffer = await blossom.download(hash);
          const decrypted = await decryptAESGCM(new Uint8Array(arrayBuffer), keyTag[1], nonceTag[1]);
          return {
            ...event,
            content: new TextDecoder().decode(decrypted)
          };
        } catch (e) {
          // Try next server
          continue;
        }
      }
    }

    return event;
  }

  private async getLabelsForEvent(eventId: string): Promise<string[]> {
    const filter: Filter = {
      kinds: [1985],
      authors: [this.pubkey],
      '#e': [eventId],
      '#L': ['mail'],
    };

    try {
      const labelEvents = await this.pool.querySync(this.relays, filter);
      return labelEvents.flatMap(ev =>
        ev.tags.filter(t => t[0] === 'l' && t[2] === 'mail').map(t => t[1])
      );
    } catch (e) {
      return [];
    }
  }

  /**
   * Add a label to an email (e.g., mark as read, move to folder).
   * Rejects with a PublishError when no relay accepted it.
   */
  async addLabel(eventId: string, label: string): Promise<void> {
    await this.ensureRelays();
    const labelEvent = finalizeEvent({
      kind: 1985,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['L', 'mail'],
        ['l', label, 'mail'],
        ['e', eventId, '', 'labelled']
      ],
      content: '',
    }, this.secretKey);

    await this.publishToOwnRelays(labelEvent, 'the label');
  }

  /**
   * Delete an email.
   * This will delete:
   * 1. The email event itself (Gift Wrap or 1301)
   * 2. All associated labels (Kind 1985)
   * 3. The Blossom blob if it exists
   *
   * Rejects with a PublishError, and keeps the blob, when no relay accepted the deletion.
   */
  async deleteEmail(email: Email, reason: string = ''): Promise<void> {
    await this.ensureRelays();

    // 1. Collect all IDs to delete from relays
    const idsToDelete: { id: string, kind: number }[] = [];

    // The main email event (Gift Wrap or 1301)
    idsToDelete.push({
      id: email.giftWrapId || email.id,
      kind: email.giftWrapId ? 1059 : 1301
    });

    // All label events (Kind 1985)
    const labelFilter: Filter = {
      kinds: [1985],
      authors: [this.pubkey],
      '#e': [email.id],
      '#L': ['mail'],
    };

    try {
      const labelEvents = await this.pool.querySync(this.relays, labelFilter);
      labelEvents.forEach(ev => idsToDelete.push({ id: ev.id, kind: 1985 }));
    } catch (e) {
      // Continue even if label lookup fails
    }

    // 2. Perform relay deletions (Kind 5)
    const deletionTags = idsToDelete.map(item => ['e', item.id]);
    // NIP-09 recommends adding 'k' tags for each kind being deleted
    const kinds = Array.from(new Set(idsToDelete.map(item => item.kind.toString())));
    kinds.forEach(k => deletionTags.push(['k', k]));

    const deletionEvent = finalizeEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags: deletionTags,
      content: reason,
    }, this.secretKey);

    await this.publishToOwnRelays(deletionEvent, 'the deletion');

    // 3. Perform Blossom deletion if needed
    const xTag = email.event.tags.find(t => t[0] === 'x');
    if (xTag) {
      const hash = xTag[1];
      const blossomServers = await this.getBlossomServersForPubkey(email.event.pubkey);
      await Promise.all(blossomServers.map(async (server) => {
        try {
          const blossom = createBlossomClient(server, this.secretKey);
          await blossom.delete(hash);
        } catch (e) {
          // Ignore individual blossom server errors
        }
      }));
    }
  }

  /**
   * Delete an event (email or label) using Kind 5 deletion request.
   * Rejects with a PublishError when no relay accepted it.
   */
  async deleteEvent(eventId: string, reason: string = '', kind?: number): Promise<void> {
    await this.ensureRelays();

    const tags = [['e', eventId]];
    if (kind !== undefined) {
      tags.push(['k', kind.toString()]);
    }

    const deletionEvent = finalizeEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags,
      content: reason,
    }, this.secretKey);

    await this.publishToOwnRelays(deletionEvent, 'the deletion');
  }

  /**
   * Resolve recipients (npub, hex pubkey, or email address) into the pubkeys to gift wrap to.
   * Email addresses share a single entry: the bridge of the sender, `_smtp@<from domain>`.
   */
  private async resolveRecipients(to: string | string[], fromAddress: string): Promise<EmailRecipient[]> {
    const nostrPubkeys = new Set<string>();
    const rcptTo = new Set<string>();

    for (const address of Array.isArray(to) ? to : [to]) {
      // Direct Nostr address (hex, npub, base36, or local part of an email)
      const pubkey = resolveNostrPubkey(address);
      if (pubkey) {
        nostrPubkeys.add(pubkey);
      } else if (address.includes('@') && !address.endsWith('@nostr')) {
        rcptTo.add(address);
      } else {
        throw new Error(`Could not resolve recipient: ${address}`);
      }
    }

    const recipients: EmailRecipient[] = Array.from(nostrPubkeys, pubkey => ({ pubkey }));

    if (rcptTo.size > 0) {
      const addresses = Array.from(rcptTo);
      const bridgeAddress = `_smtp@${fromAddress.split('@')[1]}`;
      const bridgeProfile = await nip05.queryProfile(bridgeAddress);
      if (!bridgeProfile || !bridgeProfile.pubkey) {
        throw new Error(
          `Cannot send to ${addresses.join(', ')}: no bridge found at ${bridgeAddress}. ` +
          'Set `from` to an address whose domain runs a bridge.'
        );
      }
      recipients.push({ pubkey: bridgeProfile.pubkey, rcptTo: addresses });
    }

    if (recipients.length === 0) {
      throw new Error('No recipients provided');
    }

    return recipients;
  }

  async close() {
    try {
      this.pool.destroy();
    } catch (err) {
      console.error(`Error destroying pool in NostrMailClient.close (ignored): ${err}`);
    }
  }
}

function refusalReason(result: PromiseSettledResult<string>): string | undefined {
  if (result.status === 'rejected') {
    return result.reason instanceof Error ? result.reason.message : String(result.reason);
  }
  // nostr-tools 2.23 resolves, instead of rejecting, when it cannot connect.
  const answer = String(result.value);
  return answer.startsWith('connection failure: ') ? answer : undefined;
}
