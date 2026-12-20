import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import {
  maskPhoneNumber,
  type AlertDecision,
  type ConnectionEvaluation,
  type FallbackOption,
  type Trip,
} from '../domain/index.ts';
import { evaluateAlertPolicy, type PreviousAlertRecord } from './policy.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

export interface NotificationTaskInput {
  trip: Trip & { smsAlertsEnabled?: boolean };
  evaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
}

export async function dispatchNotificationHandler(
  input: NotificationTaskInput
): Promise<AlertDecision & { messageId?: string; smsMessageId?: string; smsSent?: boolean }> {
  const dedupTable = process.env.ALERT_DEDUP_TABLE_NAME;
  const contactsTable = process.env.TRIP_CONTACTS_TABLE_NAME;
  const topicArn = process.env.SNS_ALERTS_TOPIC_ARN;
  const dedupKey = `TRIP#${input.trip.tripId}#ALERT#CONNECTION`;

  let previousAlert: PreviousAlertRecord | null = null;
  if (dedupTable) {
    const existing = await ddb.send(
      new GetCommand({
        TableName: dedupTable,
        Key: { pk: dedupKey },
      })
    );
    if (existing.Item) {
      previousAlert = {
        lastSentAtIso: existing.Item.lastSentAtIso as string,
        lastRiskLevel: existing.Item.lastRiskLevel as ConnectionEvaluation['riskLevel'],
        lastConservativeSlackMinutes: existing.Item.lastConservativeSlackMinutes as number,
      };
    }
  }

  const decision = evaluateAlertPolicy(
    input.trip,
    input.evaluation,
    input.fallbackOptions,
    previousAlert
  );

  if (!decision.shouldNotify) {
    return decision;
  }

  let messageId: string | undefined;
  let smsMessageId: string | undefined;
  let smsSent = false;

  // Ephemeral per-trip SMS delivery (only when opted in AND active contact exists)
  if (contactsTable && input.trip.smsAlertsEnabled) {
    const contactRes = await ddb.send(
      new GetCommand({
        TableName: contactsTable,
        Key: { pk: `TRIP#${input.trip.tripId}` },
      })
    );
    const contact = contactRes.Item as
      | { phoneE164?: string; status?: string; ttlEpochSeconds?: number }
      | undefined;
    const nowEpoch = Math.floor(Date.now() / 1000);
    const active =
      contact &&
      contact.status === 'ACTIVE' &&
      typeof contact.phoneE164 === 'string' &&
      (!contact.ttlEpochSeconds || contact.ttlEpochSeconds > nowEpoch);

    if (active && contact?.phoneE164) {
      const smsBody = `TransferIQ: ${decision.headline}\n${decision.body}`.slice(0, 480);
      const smsPub = await sns.send(
        new PublishCommand({
          PhoneNumber: contact.phoneE164,
          Message: smsBody,
          MessageAttributes: {
            'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
          },
        })
      );
      smsMessageId = smsPub.MessageId;
      smsSent = true;
      console.log(
        `[sms-dispatch] trip=${input.trip.tripId} to=${maskPhoneNumber(contact.phoneE164)} risk=${decision.riskLevel}`
      );
    }
  }

  // Optional topic broadcast (e.g., ops/fanout)
  if (topicArn) {
    const pub = await sns.send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: decision.headline.slice(0, 100),
        Message: JSON.stringify({
          tripId: input.trip.tripId,
          alertType: decision.alertType,
          riskLevel: decision.riskLevel,
          headline: decision.headline,
          body: decision.body,
          evaluatedAt: input.evaluation.evaluatedAt,
        }),
        MessageAttributes: {
          riskLevel: { DataType: 'String', StringValue: decision.riskLevel },
          tripId: { DataType: 'String', StringValue: input.trip.tripId },
        },
      })
    );
    messageId = pub.MessageId;
  }

  if (dedupTable && (smsSent || Boolean(messageId))) {
    await ddb.send(
      new PutCommand({
        TableName: dedupTable,
        Item: {
          pk: dedupKey,
          lastSentAtIso: input.evaluation.evaluatedAt,
          lastRiskLevel: input.evaluation.riskLevel,
          lastConservativeSlackMinutes: input.evaluation.conservativeSlackMinutes,
          ttlEpochSeconds: Math.floor(Date.now() / 1000) + 48 * 3600,
        },
      })
    );
  }

  return { ...decision, messageId, smsMessageId, smsSent };
}

export interface TestSmsInput {
  tripId: string;
  phoneE164: string;
  message: string;
}

export async function sendTestSmsHandler(
  input: TestSmsInput
): Promise<{ messageId?: string; smsSent: boolean }> {
  const pub = await sns.send(
    new PublishCommand({
      PhoneNumber: input.phoneE164,
      Message: input.message.slice(0, 480),
      MessageAttributes: {
        'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
      },
    })
  );
  console.log(
    `[sms-test] trip=${input.tripId} to=${maskPhoneNumber(input.phoneE164)} messageId=${pub.MessageId ?? 'unknown'}`
  );
  return { messageId: pub.MessageId, smsSent: true };
}
