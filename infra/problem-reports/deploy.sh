#!/usr/bin/env bash
# Create or update the Lambda behind Report a problem (handler.py). Idempotent: run it again after a change.
# Production (Vanta): tagged, its own log group kept 365 days; the account-wide Lambda Errors alarm
# (lawdie-lamba-functions-alerts, us-east-1) covers it. Prints the function URL the app posts to.
set -euo pipefail

REGION=us-east-1
NAME=lawdie-time-capture-problem-reports
REPORT_TO=abhinav@lawdie.ai
REPORT_FROM="Lawdie Time Capture <reports@reports.lawdie.co>"
SES_IDENTITY=reports.lawdie.co
# The Linear API key, a SecureString put there by hand (aws ssm put-parameter --type SecureString); never read here.
LINEAR_KEY_PARAMETER=/lawdie/time-capture/problem-reports/linear-api-key
LINEAR_TEAM_KEY=LAW
TIMEOUT=30 # SES, Parameter Store (5 s at most) and two Linear calls of 4 s at most
DESCRIPTION="Emails Report a problem submissions from the Lawdie Time Capture desktop app and files Linear tickets"
HERE="$(cd "$(dirname "$0")" && pwd)"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
TAGS="VantaDescription=$DESCRIPTION,VantaContainsUserData=false"

# Role: write its own logs, send mail from the reports identity only, read the Linear key's parameter only.
# The parameter is encrypted with the default aws/ssm key, which needs no kms:Decrypt grant of its own.
if ! aws iam get-role --role-name "$NAME" >/dev/null 2>&1; then
  aws iam create-role --role-name "$NAME" --description "$DESCRIPTION" \
    --tags Key=VantaDescription,Value="$DESCRIPTION" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  CREATED_ROLE=1
fi
aws iam put-role-policy --role-name "$NAME" --policy-name send-and-log --policy-document "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [
    {\"Effect\": \"Allow\", \"Action\": [\"ses:SendEmail\", \"ses:SendRawEmail\"], \"Resource\": \"arn:aws:ses:$REGION:$ACCOUNT:identity/$SES_IDENTITY\"},
    {\"Effect\": \"Allow\", \"Action\": \"ssm:GetParameter\", \"Resource\": \"arn:aws:ssm:$REGION:$ACCOUNT:parameter$LINEAR_KEY_PARAMETER\"},
    {\"Effect\": \"Allow\", \"Action\": [\"logs:CreateLogStream\", \"logs:PutLogEvents\"], \"Resource\": \"arn:aws:logs:$REGION:$ACCOUNT:log-group:/aws/lambda/$NAME:*\"}
  ]
}"
[ "${CREATED_ROLE:-}" ] && sleep 10 # a new role takes a moment before Lambda may assume it

# Log group, created here so its retention is deliberate.
LOG_GROUP="/aws/lambda/$NAME"
aws logs create-log-group --region "$REGION" --log-group-name "$LOG_GROUP" --tags "$TAGS" 2>/dev/null || true
aws logs put-retention-policy --region "$REGION" --log-group-name "$LOG_GROUP" --retention-in-days 365

ZIP="$(mktemp -d)/function.zip"
(cd "$HERE" && zip -q "$ZIP" handler.py)
# The app key lives in the app's source; the function gets only its hash.
KEY="$(sed -nE 's/^export const PROBLEM_REPORT_KEY = "([^"]+)";.*/\1/p' "$HERE/../../src/shared/problemReport.ts")"
[ -n "$KEY" ] || { echo "PROBLEM_REPORT_KEY not found in src/shared/problemReport.ts" >&2; exit 1; }
KEY_SHA256="$(printf %s "$KEY" | shasum -a 256 | cut -c1-64)"
ENV="Variables={REPORT_TO=$REPORT_TO,REPORT_FROM='$REPORT_FROM',KEY_SHA256=$KEY_SHA256,LINEAR_KEY_PARAMETER=$LINEAR_KEY_PARAMETER,LINEAR_TEAM_KEY=$LINEAR_TEAM_KEY}"

if aws lambda get-function --region "$REGION" --function-name "$NAME" >/dev/null 2>&1; then
  aws lambda update-function-code --region "$REGION" --function-name "$NAME" --zip-file "fileb://$ZIP" >/dev/null
  aws lambda wait function-updated-v2 --region "$REGION" --function-name "$NAME"
  aws lambda update-function-configuration --region "$REGION" --function-name "$NAME" --environment "$ENV" \
    --timeout "$TIMEOUT" --description "$DESCRIPTION" >/dev/null
else
  aws lambda create-function --region "$REGION" --function-name "$NAME" --description "$DESCRIPTION" \
    --runtime python3.12 --architectures arm64 --handler handler.handler --timeout "$TIMEOUT" --memory-size 256 \
    --role "arn:aws:iam::$ACCOUNT:role/$NAME" --zip-file "fileb://$ZIP" --environment "$ENV" \
    --tags "$TAGS" >/dev/null
fi
aws lambda wait function-updated-v2 --region "$REGION" --function-name "$NAME"
# Two at a time at most: a flood of reports cannot run up the bill or the inbox.
aws lambda put-function-concurrency --region "$REGION" --function-name "$NAME" --reserved-concurrent-executions 2 >/dev/null

# A public URL (the installed app has no AWS credentials). The handler wants the app key; the recipient is fixed there.
if ! aws lambda get-function-url-config --region "$REGION" --function-name "$NAME" >/dev/null 2>&1; then
  aws lambda create-function-url-config --region "$REGION" --function-name "$NAME" --auth-type NONE >/dev/null
  aws lambda add-permission --region "$REGION" --function-name "$NAME" --statement-id public-url \
    --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --region "$REGION" --function-name "$NAME" --statement-id public-url-invoke \
    --action lambda:InvokeFunction --principal '*' --invoked-via-function-url >/dev/null
fi
aws lambda get-function-url-config --region "$REGION" --function-name "$NAME" --query FunctionUrl --output text
