import { Event } from 'nostr-tools/core';

export interface Email {
  id: string; // Event ID
  giftWrapId?: string; // The Gift Wrap (kind 1059) ID, used for deletion
  from: {
    address: string;
    pubkey?: string;
  };
  to: {
    address: string;
    pubkey?: string;
  }[];
  subject?: string;
  text?: string;
  html?: string;
  date: Date;
  attachments: Attachment[];
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  folder: string; // 'inbox', 'trash', 'archive', etc.
  mime: string; // The raw MIME content
  event: Event; // The original kind 1301 event (decrypted)
}

export interface Attachment {
  filename: string;
  contentType: string;
  content: ArrayBuffer;
  size: number;
  contentId?: string;
}

export interface SendEmailOptions {
  /**
   * Sender address, without a display name. Defaults to `<npub>@nostr`.
   *
   * Required to send to an ordinary email address: the email goes through the
   * bridge of this address's domain. With `mime`, use the address of its From
   * header.
   */
  from?: string;
  to: string | string[]; // npubs and email addresses, mixed freely
  subject: string;
  text?: string;
  html?: string;
  attachments?: Attachment[];
  selfCopy?: boolean; // Default to true, send a copy to oneself
  mime?: string; // Optional raw MIME content
  /**
   * Legacy SMTP sender address. Set when a bridge forwards an inbound
   * SMTP email to a nostr user, per the spec:
   * https://github.com/nogringo/nostr-mail/blob/main/nostrhub/nostr-mail-core.md
   *
   * When provided, the resulting rumor carries a `mail-from` tag with
   * this value, and the outbound bridge auto-derivation is skipped.
   */
  mailFrom?: string;
}

export enum MailFolder {
  INBOX = 'inbox',
  TRASH = 'folder:trash',
  ARCHIVE = 'folder:archive',
  SPAM = 'folder:spam',
}

export enum MailFlag {
  STARRED = 'flag:starred',
  IMPORTANT = 'flag:important',
}

export enum MailState {
  READ = 'state:read',
}
