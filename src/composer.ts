import { createMimeMessage } from 'mimetext';
import * as nip19 from 'nostr-tools/nip19';
import { resolveNostrPubkey } from './address.js';
import { SendEmailOptions } from './types.js';

export class EmailComposer {
  composeMime(options: SendEmailOptions, fromAddress: string): string {
    const msg = createMimeMessage();

    msg.setSender(fromAddress);
    
    const recipients = Array.isArray(options.to) ? options.to : [options.to];
    msg.setRecipients(recipients.map(r => this.toMailAddress(r)));
    
    msg.setSubject(options.subject);

    if (options.text) {
      msg.addMessage({
        contentType: 'text/plain',
        data: options.text
      });
    }

    if (options.html) {
      msg.addMessage({
        contentType: 'text/html',
        data: options.html
      });
    }

    if (options.attachments) {
      options.attachments.forEach(a => {
        msg.addAttachment({
          filename: a.filename,
          contentType: a.contentType,
          data: Buffer.from(a.content).toString('base64'),
        });
      });
    }

    return msg.asRaw();
  }

  /** Give a bare pubkey (npub, hex or base36) the domain that a mail address needs. */
  private toMailAddress(recipient: string): string {
    const pubkey = recipient.includes('@') ? null : resolveNostrPubkey(recipient);
    return pubkey ? `${nip19.npubEncode(pubkey)}@nostr` : recipient;
  }
}
