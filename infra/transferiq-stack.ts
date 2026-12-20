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

    const liveFeedEnv = {
      TRAIN_FEED_PROVIDER: process.env.TRAIN_FEED_PROVIDER ?? 'demo',
      LIVE_TRAIN_API_URL: process.env.LIVE_TRAIN_API_URL ?? '',
      LIVE_TRAIN_API_KEY: process.env.LIVE_TRAIN_API_KEY ?? '',
      LIVE_TRAIN_AUTH_MODE: process.env.LIVE_TRAIN_AUTH_MODE ?? 'x-api-key',
      LIVE_TRAIN_PROVIDER_NAME: process.env.LIVE_TRAIN_PROVIDER_NAME ?? 'irctc_dev',
      LIVE_TRAIN_DATE_PARAM: process.env.LIVE_TRAIN_DATE_PARAM ?? 'date',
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
        EVENT_BUS_NAME: eventBus.eventBusName,
        ...liveFeedEnv,
      },
    });
    observationsTable.grantReadWriteData(ingestionLambda);
    eventBus.grantPutEventsTo(ingestionLambda);

    // Periodic feed poll via EventBridge Rule (every 5 minutes)
    new events.Rule(this, 'PeriodicFeedPollRule', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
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
    httpApi.addRoutes({
      path: '/health',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/api/health',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trains/status',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/catalog/stations',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/catalog/corridor',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/catalog/trains/{trainNo}',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trips',
      methods: [apigwv2.HttpMethod.POST],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trips/{tripId}/pack',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trips/{tripId}',
      methods: [apigwv2.HttpMethod.PATCH],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trips/{tripId}/notifications/sms',
      methods: [apigwv2.HttpMethod.POST, apigwv2.HttpMethod.DELETE],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/trips/{tripId}/complete',
      methods: [apigwv2.HttpMethod.POST],
      integration: apiIntegration,
    });
    httpApi.addRoutes({
      path: '/webhooks/sms/inbound',
      methods: [apigwv2.HttpMethod.POST],
      integration: apiIntegration,
    });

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
