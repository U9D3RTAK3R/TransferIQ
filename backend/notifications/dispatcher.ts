import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import type {
  AlertDecision,
  ConnectionEvaluation,
  FallbackOption,
  Trip,
} from '../domain/index.ts';
import { evaluateAlertPolicy, type PreviousAlertRecord } from './policy.ts';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

export interface NotificationTaskInput {
  trip: Trip;
  evaluation: ConnectionEvaluation;
  fallbackOptions: FallbackOption[];
}

export async function dispatchNotificationHandler(
  input: NotificationTaskInput
): Promise<AlertDecision & { messageId?: string }> {
  const dedupTable = process.env.ALERT_DEDUP_TABLE_NAME;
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

  if (dedupTable) {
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

  return { ...decision, messageId };
}
