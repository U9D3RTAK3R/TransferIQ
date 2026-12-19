import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import type { Notifier, SmsMessage } from './notifier.ts';

export class SnsSmsSender implements Notifier {
  private readonly sns = new SNSClient({});
  private readonly sent: SmsMessage[] = [];

  async sendSms(message: Omit<SmsMessage, 'sentAtIso'>): Promise<SmsMessage> {
    const sent: SmsMessage = { ...message, sentAtIso: new Date().toISOString() };
    await this.sns.send(new PublishCommand({
      PhoneNumber: message.to,
      Message: message.body,
      MessageAttributes: {
        'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
      },
    }));
    this.sent.push(sent);
    return sent;
  }

  listOutbox(): SmsMessage[] {
    return [...this.sent];
  }
}
