import * as cdk from 'aws-cdk-lib';
import { TransferIqStack } from './transferiq-stack.ts';

const app = new cdk.App();

new TransferIqStack(app, 'TransferIqFogModeStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-southeast-2',
  },
  description:
    'TransferIQ (Fog Mode): Event-driven train-connection risk alerts with offline journey packs.',
});
