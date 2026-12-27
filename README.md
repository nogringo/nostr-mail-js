# nostr-mail

A JavaScript library for Nostr-based email.

## Features

- **Send Emails**: Send to Nostr users (`npub`) or legacy email addresses (via bridge).
- **Receive Emails**: Real-time listening for incoming emails or full inbox listing.
- **Large Attachments**: Automatically handles emails of 28 KB or more using **Blossom** storage (encrypted with AES-GCM).
- **Labels & Folders**: Organize emails using NIP-32 labels (Inbox, Trash, Starred, etc.).
- **Cross-Platform**: Works in Node.js and the browser.

## Installation

```bash
npm install nostr-mail
```

## Usage

### Initialize Client

```javascript
import { NostrMailClient } from 'nostr-mail';
import { generateSecretKey } from 'nostr-tools/pure';

const secretKey = generateSecretKey();

const client = new NostrMailClient(secretKey);
```

### Send an Email

By default, `sendEmail` sends a copy to yourself so it appears in your "Sent" or "Inbox" view.

```javascript
await client.sendEmail({
  to: 'npub1...',
  subject: 'Hello from Nostr',
  text: 'Hey! This is a private email sent over Nostr.',
  html: '<b>Hey!</b> This is a private email sent over Nostr.',
  selfCopy: true // Optional, defaults to true
});
```

To reach an ordinary email address, set `from` to your address on a domain that runs a bridge. The bridge is looked up at `_smtp@<from domain>` with NIP-05, and relays the email over SMTP.

```javascript
await client.sendEmail({
  from: 'alice@bridge.com', // defaults to '<your npub>@nostr', which has no bridge
  to: 'bob@example.com',
  subject: 'Hello from Nostr',
  text: 'Hey Bob!'
});
```

`to` also takes a list, which can mix Nostr users and ordinary addresses. Each Nostr user gets their own gift wrap, and the bridge gets one for all the ordinary addresses. Nothing is sent if one of the recipients cannot be resolved.

```javascript
await client.sendEmail({
  from: 'alice@bridge.com',
  to: ['npub1...', 'bob@example.com', 'carol@example.com'],
  subject: 'Hello everyone',
  text: 'Hey all!'
});
```

`sendEmail` rejects with an `EmailDeliveryError` when no relay accepted the email for a recipient. The other recipients did get it, so resend to the ones in `failures` only. If nobody got it, no copy is sent to yourself. A failed copy to yourself does not reject.

```javascript
import { EmailDeliveryError } from 'nostr-mail';

try {
  await client.sendEmail(email);
} catch (error) {
  if (!(error instanceof EmailDeliveryError)) throw error;
  for (const { to, refusals } of error.failures) {
    console.error(to, refusals); // ['npub1...'], [{ url: 'wss://...', reason: 'blocked: ...' }]
  }
}
```

### Receive & List Emails

```javascript
// Real-time listener
const stop = client.onEmail((email) => {
  console.log('New email:', email.subject);
});

// Full inbox listing (NIP-09 filtered)
const emails = await client.listEmails();
emails.forEach(email => {
  console.log(`${email.folder}: ${email.subject}`);
});
```

### Manage Labels & Folders

Labels are used to track the state (read/unread) and organization (folders).

```javascript
// Mark as read
await client.addLabel(email.id, 'state:read');

// Move to "done" folder
await client.addLabel(email.id, 'folder:done');

// Star an email
await client.addLabel(email.id, 'flag:starred');
```

### Delete an Email

Deletes the email from relays, removes all associated labels, and cleans up Blossom storage.

```javascript
await client.deleteEmail(email, 'Reason for deletion');
```

`addLabel`, `deleteEmail` and `deleteEvent` reject with a `PublishError` when no relay accepted the event. Its `refusals` give the reason of each relay. The Blossom blob is deleted only once a relay accepted the deletion.
