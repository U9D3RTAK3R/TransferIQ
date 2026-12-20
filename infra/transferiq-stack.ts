import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import type { Construct } from 'constructs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function envFirst(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  return undefined;
}

export class TransferIqStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 1. Operational DynamoDB Tables (Observations kept separate from Trips)
    const observationsTable = new dynamodb.Table(this, 'TrainObservationsTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttlEpochSeconds',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const tripsTable = new dynamodb.Table(this, 'TripsTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttlEpochSeconds',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    tripsTable.addGlobalSecondaryIndex({
      indexName: 'TrainDateIndex',
      partitionKey: { name: 'leg1TrainKey', type: dynamodb.AttributeType.STRING },
    });
    tripsTable.addGlobalSecondaryIndex({
      indexName: 'TrainDateIndexLeg2',
      partitionKey: { name: 'leg2TrainKey', type: dynamodb.AttributeType.STRING },
    });

    // Separate ephemeral contacts table for trip-scoped SMS opt-in (TTL backstop + hard delete on complete/expiry)
    const tripContactsTable = new dynamodb.Table(this, 'TripContactsTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttlEpochSeconds',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const alertDedupTable = new dynamodb.Table(this, 'AlertDeduplicationTable', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttlEpochSeconds',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // 2. SNS Alerts Topic
    const alertsTopic = new sns.Topic(this, 'ConnectionAlertsTopic', {
      displayName: 'TransferIQ Fog Mode Connection Alerts',
    });

    // 4. EventBridge Bus & SQS + DLQ Decoupling
    const eventBus = new events.EventBus(this, 'TransferIqEventBus', {
      eventBusName: 'transferiq-fog-mode-bus',
    });

    const evaluationDlq = new sqs.Queue(this, 'ConnectionEvaluationDlq', {
      retentionPeriod: cdk.Duration.days(7),
    });

    const evaluationQueue = new sqs.Queue(this, 'ConnectionEvaluationQueue', {
      visibilityTimeout: cdk.Duration.seconds(60),
      deadLetterQueue: {
        queue: evaluationDlq,
        maxReceiveCount: 3,
      },
    });

    const liveBaseUrl =
      envFirst('LIVE_TRAIN_API_URL', 'AUTHORIZED_FEED_BASE_URL') ?? '';
    const liveApiKey =
      envFirst('LIVE_TRAIN_API_KEY', 'AUTHORIZED_FEED_API_KEY') ?? '';
    const liveAuthMode =
      envFirst('LIVE_TRAIN_AUTH_MODE', 'AUTHORIZED_FEED_AUTH_MODE') ?? 'x-api-key';
    const liveProviderName =
      envFirst('LIVE_TRAIN_PROVIDER_NAME', 'AUTHORIZED_FEED_PROVIDER_NAME') ?? 'irctc_dev';
    const liveStatusPath = envFirst('LIVE_TRAIN_STATUS_PATH', 'AUTHORIZED_FEED_STATUS_PATH');
    const liveRapidApiHost = envFirst(
      'LIVE_TRAIN_RAPIDAPI_HOST',
      'AUTHORIZED_FEED_RAPIDAPI_HOST'
    );
    const liveTrainParam = envFirst('LIVE_TRAIN_TRAIN_PARAM', 'AUTHORIZED_FEED_TRAIN_PARAM');
    const liveDateParam = envFirst('LIVE_TRAIN_DATE_PARAM', 'AUTHORIZED_FEED_DATE_PARAM') ?? 'date';
    const liveApiKeyParam = envFirst(
      'AUTHORIZED_FEED_API_KEY_PARAM',
      'LIVE_TRAIN_API_KEY_PARAM'
    );
    const irctcCatalogBaseUrl = envFirst('IRCTC_CATALOG_BASE_URL');
    const irctcCatalogApiKey = envFirst('IRCTC_CATALOG_API_KEY');

    const liveFeedEnv: Record<string, string> = {
      TRAIN_FEED_PROVIDER: envFirst('TRAIN_FEED_PROVIDER') ?? 'demo',
      LIVE_TRAIN_API_URL: liveBaseUrl,
      AUTHORIZED_FEED_BASE_URL: liveBaseUrl,
      LIVE_TRAIN_API_KEY: liveApiKey,
      AUTHORIZED_FEED_API_KEY: liveApiKey,
      LIVE_TRAIN_AUTH_MODE: liveAuthMode,
      AUTHORIZED_FEED_AUTH_MODE: liveAuthMode,
      LIVE_TRAIN_PROVIDER_NAME: liveProviderName,
      AUTHORIZED_FEED_PROVIDER_NAME: liveProviderName,
      LIVE_TRAIN_DATE_PARAM: liveDateParam,
      AUTHORIZED_FEED_DATE_PARAM: liveDateParam,
      ...(liveStatusPath
        ? {
            LIVE_TRAIN_STATUS_PATH: liveStatusPath,
            AUTHORIZED_FEED_STATUS_PATH: liveStatusPath,
          }
        : {}),
      ...(liveRapidApiHost
        ? {
            LIVE_TRAIN_RAPIDAPI_HOST: liveRapidApiHost,
            AUTHORIZED_FEED_RAPIDAPI_HOST: liveRapidApiHost,
          }
        : {}),
      ...(liveTrainParam
        ? {
            LIVE_TRAIN_TRAIN_PARAM: liveTrainParam,
            AUTHORIZED_FEED_TRAIN_PARAM: liveTrainParam,
          }
        : {}),
      ...(liveApiKeyParam
        ? {
            AUTHORIZED_FEED_API_KEY_PARAM: liveApiKeyParam,
            LIVE_TRAIN_API_KEY_PARAM: liveApiKeyParam,
          }
        : {}),
      ...(irctcCatalogBaseUrl ? { IRCTC_CATALOG_BASE_URL: irctcCatalogBaseUrl } : {}),
      ...(irctcCatalogApiKey ? { IRCTC_CATALOG_API_KEY: irctcCatalogApiKey } : {}),
    };

    // 5. Lambda Functions (with X-Ray tracing enabled)
    const ingestionLambda = new lambda.Function(this, 'IngestionLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handler.handler',
      code: lambda.Code.fromAsset(path.join(repoRoot, 'dist/lambda/ingestion')),
      timeout: cdk.Duration.seconds(30),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        OBSERVATIONS_TABLE_NAME: observationsTable.tableName,
        TRIPS_TABLE_NAME: tripsTable.tableName,
        EVENT_BUS_NAME: eventBus.eventBusName,
        ...liveFeedEnv,
      },
    });
    observationsTable.grantReadWriteData(ingestionLambda);
    tripsTable.grantReadData(ingestionLambda);
    eventBus.grantPutEventsTo(ingestionLambda);

    // Periodic feed poll via EventBridge Rule (every 30 minutes)
    new events.Rule(this, 'PeriodicFeedPollRule', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(30)),
      enabled: true,
      targets: [new targets.LambdaFunction(ingestionLambda)],
    });

    const fallbackSearchLambda = new lambda.Function(this, 'FallbackSearchLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'fallback-task.fallbackSearchTaskHandler',
      code: lambda.Code.fromAsset(path.join(repoRoot, 'dist/lambda/connection-engine')),
      timeout: cdk.Duration.seconds(20),
      tracing: lambda.Tracing.ACTIVE,
    });

    const notificationLambda = new lambda.Function(this, 'NotificationDispatcherLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'dispatcher.dispatchNotificationHandler',
      code: lambda.Code.fromAsset(path.join(repoRoot, 'dist/lambda/notifications')),
      timeout: cdk.Duration.seconds(20),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        ALERT_DEDUP_TABLE_NAME: alertDedupTable.tableName,
        TRIP_CONTACTS_TABLE_NAME: tripContactsTable.tableName,
        SNS_ALERTS_TOPIC_ARN: alertsTopic.topicArn,
      },
    });
    alertDedupTable.grantReadWriteData(notificationLambda);
    tripContactsTable.grantReadData(notificationLambda);
    alertsTopic.grantPublish(notificationLambda);
    // Direct SMS PublishCommand({ PhoneNumber }) requires sns:Publish without a TopicArn resource.
    // Explicit Deny on topics other than alertsTopic is avoided here since SMS uses direct phone publish.
    notificationLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['sns:Publish'],
        resources: ['*'],
      })
    );

    // 6. Step Functions State Machine (Fallback Search -> Alert Policy & SNS Dispatch)
    const searchFallbacksTask = new tasks.LambdaInvoke(this, 'SearchFallbackTrains', {
      lambdaFunction: fallbackSearchLambda,
      outputPath: '$.Payload',
    });
    searchFallbacksTask.addRetry({
      maxAttempts: 2,
      interval: cdk.Duration.seconds(2),
      backoffRate: 2,
    });

    const dispatchAlertTask = new tasks.LambdaInvoke(this, 'EvaluateAndDispatchAlert', {
      lambdaFunction: notificationLambda,
      outputPath: '$.Payload',
    });
    dispatchAlertTask.addRetry({
      maxAttempts: 3,
      interval: cdk.Duration.seconds(2),
      backoffRate: 2,
    });

    const workflowFailed = new sfn.Fail(this, 'FallbackWorkflowFailed', {
      cause: 'Unhandled error during fallback search or alert dispatch',
    });
    searchFallbacksTask.addCatch(workflowFailed, { resultPath: '$.error' });
    dispatchAlertTask.addCatch(workflowFailed, { resultPath: '$.error' });

    const fallbackWorkflow = new sfn.StateMachine(this, 'FallbackAndAlertStateMachine', {
      definitionBody: sfn.DefinitionBody.fromChainable(
        searchFallbacksTask.next(dispatchAlertTask)
      ),
      tracingEnabled: true,
    });

    // 7. Connection Evaluator Lambda (triggered by SQS)
    const evaluatorLambda = new lambda.Function(this, 'ConnectionEvaluatorLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'evaluator-handler.sqsEvaluatorHandler',
      code: lambda.Code.fromAsset(path.join(repoRoot, 'dist/lambda/connection-engine')),
      timeout: cdk.Duration.seconds(30),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        OBSERVATIONS_TABLE_NAME: observationsTable.tableName,
        TRIPS_TABLE_NAME: tripsTable.tableName,
        FALLBACK_WORKFLOW_ARN: fallbackWorkflow.stateMachineArn,
      },
    });
    observationsTable.grantReadData(evaluatorLambda);
    tripsTable.grantReadWriteData(evaluatorLambda);
    fallbackWorkflow.grantStartExecution(evaluatorLambda);
    evaluatorLambda.addEventSource(
      new lambdaEventSources.SqsEventSource(evaluationQueue, { batchSize: 10 })
    );

    // Route TrainStatusUpdated events from EventBridge -> SQS
    new events.Rule(this, 'RouteTrainStatusToEvaluationQueue', {
      eventBus,
      eventPattern: {
        source: ['transferiq.ingestion'],
        detailType: ['TrainStatusUpdated'],
      },
      targets: [new targets.SqsQueue(evaluationQueue)],
    });

    // 8. HTTP API Gateway -> Trip & Offline Journey Pack API Lambda
    const apiLambda = new lambda.Function(this, 'TripApiLambda', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'api-handler.apiHandler',
      code: lambda.Code.fromAsset(path.join(repoRoot, 'dist/lambda/connection-engine')),
      timeout: cdk.Duration.seconds(15),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        OBSERVATIONS_TABLE_NAME: observationsTable.tableName,
        TRIPS_TABLE_NAME: tripsTable.tableName,
        TRIP_CONTACTS_TABLE_NAME: tripContactsTable.tableName,
        ALERT_DEDUP_TABLE_NAME: alertDedupTable.tableName,
        EVENT_BUS_NAME: eventBus.eventBusName,
        ...liveFeedEnv,
      },
    });
    observationsTable.grantReadWriteData(apiLambda);
    eventBus.grantPutEventsTo(apiLambda);
    tripsTable.grantReadWriteData(apiLambda);
    tripContactsTable.grantReadWriteData(apiLambda);
    alertDedupTable.grantReadWriteData(apiLambda);
    // Immediate post-opt-in SMS evaluation publishes directly to a phone number.
    apiLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['sns:Publish'],
        resources: ['*'],
      })
    );

    const httpApi = new apigwv2.HttpApi(this, 'TransferIqHttpApi', {
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.PATCH,
          apigwv2.CorsHttpMethod.DELETE,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['Content-Type', 'Authorization'],
      },
    });

    const apiIntegration = new apigwv2Integrations.HttpLambdaIntegration(
      'TripApiIntegration',
      apiLambda
    );
    const addApiRoutes = (routePath: string, methods: apigwv2.HttpMethod[]) => {
      // Register both prefixed and unprefixed routes so the frontend works with
      // VITE_API_BASE_URL set to either the API origin or an origin ending in /api.
      httpApi.addRoutes({ path: routePath, methods, integration: apiIntegration });
      httpApi.addRoutes({ path: `/api${routePath}`, methods, integration: apiIntegration });
    };

    addApiRoutes('/health', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/trains/status', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/catalog/stations', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/catalog/corridor', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/catalog/trains/{trainNo}', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/trips', [apigwv2.HttpMethod.POST]);
    addApiRoutes('/trips/{tripId}/pack', [apigwv2.HttpMethod.GET]);
    addApiRoutes('/trips/{tripId}/preferences', [apigwv2.HttpMethod.PATCH]);
    addApiRoutes('/trips/{tripId}', [apigwv2.HttpMethod.PATCH]);
    addApiRoutes('/trips/{tripId}/notifications/sms', [
      apigwv2.HttpMethod.POST,
      apigwv2.HttpMethod.DELETE,
    ]);
    addApiRoutes('/trips/{tripId}/notifications/sms/test', [apigwv2.HttpMethod.POST]);
    addApiRoutes('/trips/{tripId}/complete', [apigwv2.HttpMethod.POST]);
    addApiRoutes('/webhooks/sms/inbound', [apigwv2.HttpMethod.POST]);

    // 9. CloudWatch Observability (DLQ Alarm + Dashboard)
    new cloudwatch.Alarm(this, 'EvaluationDlqAlarm', {
      metric: evaluationDlq.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription: 'Alerts when any TrainStatusUpdated event lands in the evaluation DLQ.',
    });

    const dashboard = new cloudwatch.Dashboard(this, 'TransferIqDashboard', {
      dashboardName: 'TransferIQ-FogMode-Operations',
    });
    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Ingestion & Evaluator Invocations / Errors',
        left: [
          ingestionLambda.metricInvocations(),
          ingestionLambda.metricErrors(),
          evaluatorLambda.metricInvocations(),
          evaluatorLambda.metricErrors(),
        ],
      }),
      new cloudwatch.GraphWidget({
        title: 'SQS Queue Depth & Step Functions Executions',
        left: [
          evaluationQueue.metricApproximateNumberOfMessagesVisible(),
          evaluationDlq.metricApproximateNumberOfMessagesVisible(),
          fallbackWorkflow.metricSucceeded(),
          fallbackWorkflow.metricFailed(),
        ],
      })
    );

    // Stack Outputs
    new cdk.CfnOutput(this, 'HttpApiUrl', { value: httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'AlertsTopicArn', { value: alertsTopic.topicArn });
  }
}
