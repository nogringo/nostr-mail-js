import { describe, expect, it } from 'vitest';
import * as nip19 from 'nostr-tools/nip19';
import { encodePubkeyToBase36 } from '../src/address.js';
import { EmailComposer } from '../src/composer.js';

const pubkey = 'b22b06b051fd5232966a9344a634d956c3dc33a7f5ecdcad9ed11ddc4120a7f2';
const npub = nip19.npubEncode(pubkey);

const toHeader = (to: string | string[]) =>
  new EmailComposer()
    .composeMime({ to, subject: 'Hi', text: 'Hi' }, 'alice@bridge.test')
    .match(/^To: (.*(?:\r?\n .*)*)/m)?.[1]
    .replace(/\r?\n/g, '');

describe('EmailComposer To header', () => {
  it.each([
    ['npub', npub],
    ['hex pubkey', pubkey],
    ['base36 pubkey', encodePubkeyToBase36(pubkey)!],
  ])('writes a bare %s as an @nostr address', (_, to) => {
    expect(toHeader(to)).toBe(`<${npub}@nostr>`);
  });

  it('keeps the addresses that have a domain', () => {
    const to = [`${npub}@bridge.test`, 'bob@example.com'];

    expect(toHeader(to)).toBe(`<${npub}@bridge.test>, <bob@example.com>`);
  });
});
