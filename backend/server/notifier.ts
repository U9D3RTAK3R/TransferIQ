export interface SmsMessage {
  to: string;
  body: string;
  tripId: string;
  idempotencyKey: string;
  sentAtIso: string;
}

export interface Notifier {
  sendSms(message: Omit<SmsMessage, 'sentAtIso'>): Promise<SmsMessage>;
  listOutbox(): SmsMessage[];
}

export class MockSmsSender implements Notifier {
  public readonly outbox: SmsMessage[] = [];
  async sendSms(message: Omit<SmsMessage, 'sentAtIso'>): Promise<SmsMessage> {
    const sent: SmsMessage = { ...message, sentAtIso: new Date().toISOString() };
    this.outbox.push(sent);
    console.log(`[mock-sms] to=${sent.to} trip=${sent.tripId} :: ${sent.body}`);
    return sent;
  }
  listOutbox(): SmsMessage[] {
    return [...this.outbox];
  }
}
