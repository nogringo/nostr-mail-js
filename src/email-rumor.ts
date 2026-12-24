import { SendEmailOptions } from './types.js';

/**
 * The unsigned kind 1301 rumor produced by [buildEmailRumor].
 *
 * Has the shape NIP-59's `wrapEvent` expects (no `id`, `pubkey`, `sig`).
 * Mutable on purpose: the caller may push Blossom-related tags onto it
 * and replace `content` when the MIME exceeds the inline threshold.
 */
export interface EmailRumor {
  kind: 1301;
  created_at: number;
  tags: string[][];
  content: string;
}

/** A pubkey that gets its own gift wrap: a Nostr user, or the bridge. */
export interface EmailRecipient {
  pubkey: string;
  /** For the bridge only: the ordinary addresses it relays the email to. */
  rcptTo?: string[];
}

export interface BuildEmailRumorInput {
  options: SendEmailOptions;
  /** Goes in the `from` tag, and in `mail-from` when sending through a bridge. */
  fromAddress: string;
  /** The recipient of the gift wrap, or all of them for the sender's own copy. */
  recipients: EmailRecipient[];
  /** Raw RFC 2822 MIME, inline. */
  mime: string;
  /** Unix time in seconds, now by default. */
  createdAt?: number;
}

/**
 * Build the unsigned kind 1301 rumor for an email send.
 *
 * Bridge semantics (per nostr-mail-core spec):
 * - `options.mailFrom` set: caller is forwarding from a non-nostr sender
 *   (e.g. an inbound-bridge handing an SMTP email to a nostr user).
 *   Add `mail-from` with the legacy address; do NOT add `rcpt-to`.
 * - `options.mailFrom` unset and a recipient has `rcptTo`: outbound nostr →
 *   SMTP. Add `mail-from` (the From address) and one `rcpt-to`
 *   per legacy recipient.
 * - Otherwise: direct nostr-to-nostr, no bridge tags.
 */
export function buildEmailRumor(input: BuildEmailRumorInput): EmailRumor {
  const { options, fromAddress, recipients, mime } = input;
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000);
  const rcptTo = recipients.flatMap((r) => r.rcptTo ?? []);
  const toField = Array.isArray(options.to)
    ? options.to.join(', ')
    : options.to;

  const tags: string[][] = [
    ...recipients.map((r) => ['p', r.pubkey]),
    ['subject', options.subject],
    ['from', fromAddress],
    ['to', toField],
    ['date', createdAt.toString()],
  ];

  if (options.mailFrom) {
    tags.push(['mail-from', options.mailFrom]);
  } else if (rcptTo.length > 0) {
    tags.push(['mail-from', fromAddress]);
    rcptTo.forEach((r) => tags.push(['rcpt-to', r]));
  }

  return {
    kind: 1301,
    created_at: createdAt,
    tags,
    content: mime,
  };
}
