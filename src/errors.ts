export interface RelayRefusal {
  url: string;
  reason: string;
}

export interface DeliveryFailure {
  /** The npub of the recipient, or the ordinary addresses behind the bridge. */
  to: string[];
  refusals: RelayRefusal[];
}

/**
 * No relay accepted the email for the recipients in `failures`.
 * The other recipients of the same email did get it.
 */
export class EmailDeliveryError extends Error {
  readonly failures: DeliveryFailure[];

  constructor(failures: DeliveryFailure[]) {
    super(failures.map(describeFailure).join('\n'));
    this.name = 'EmailDeliveryError';
    this.failures = failures;
  }
}

/** No relay accepted a label or a deletion. */
export class PublishError extends Error {
  readonly refusals: RelayRefusal[];

  constructor(subject: string, refusals: RelayRefusal[]) {
    super(describeRefusals(subject, refusals));
    this.name = 'PublishError';
    this.refusals = refusals;
  }
}

function describeFailure({ to, refusals }: DeliveryFailure): string {
  return describeRefusals(`the email for ${to.join(', ')}`, refusals);
}

function describeRefusals(subject: string, refusals: RelayRefusal[]): string {
  const reasons = refusals.map(({ url, reason }) => `${url} (${reason})`).join(', ');
  return `No relay accepted ${subject}: ${reasons || 'no relay to publish to'}`;
}
