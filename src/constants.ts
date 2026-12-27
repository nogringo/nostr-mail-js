export const BOOTSTRAP_RELAYS = [
  'wss://purplepag.es',
  'wss://relay.damus.io'
];

export const DEFAULT_RELAYS = [
  'wss://relay.camelus.app',
  'wss://nostr-01.yakihonne.com',
  'wss://relay.damus.io',
  'wss://nostr-01.uid.ovh',
  'wss://nostr-02.uid.ovh',
  'wss://relay.primal.net'
];

export const DEFAULT_DM_RELAYS = [
  'wss://relay.nostrcheck.me',
  'wss://nostr-01.uid.ovh',
  'wss://nostr-02.uid.ovh',
];

export const DEFAULT_BLOSSOM_SERVERS = [
  'https://blossom.yakihonne.com',
  'https://blossom-01.uid.ovh',
  'https://blossom-02.uid.ovh',
  'https://blossom.primal.net',
];

/**
 * Size in bytes from which the JSON-encoded email event (rumor) goes to Blossom storage.
 * Relays commonly refuse events over 65536 bytes (strfry's default `maxEventSize`).
 * NIP-44 pads in steps: a rumor of up to 28672 bytes gives a gift wrap of 55 KB,
 * one more byte gives 66 KB.
 */
export const BLOSSOM_THRESHOLD = 28672;
