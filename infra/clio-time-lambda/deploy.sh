#!/usr/bin/env bash
# Deploys the Clio time writer (handler.py) as the Lambda lawdie-demo-clio-time, with its role, log group and
# Function URL. Safe to run again: everything is created once and updated after that.
#
#   infra/clio-time-lambda/deploy.sh          deploy, then print the URL's host
#   infra/clio-time-lambda/deploy.sh --env    also write LAWDIE_CLIO_TIME_URL and LAWDIE_CLIO_TIME_KEY into the
#                                             repo's git-ignored .env, which `npm run demo:<key>` reads
#
# The shared key is made once and kept in Secrets Manager (lawdie-demos/clio-time-key). The Lambda holds only its
# SHA-256, so the key is in no function setting. Nothing here prints the key.
set -euo pipefail
cd "$(dirname "$0")"

REGION=us-east-1
ACCOUNT=719972188320
FN=lawdie-demo-clio-time
ROLE=lawdie-demo-clio-time-role
KEY_SECRET=lawdie-demos/clio-time-key
LOGS=/aws/lambda/$FN
export AWS_DEFAULT_REGION=$REGION AWS_PAGER=""

[ "$(aws sts get-caller-identity --query Account --output text)" = "$ACCOUNT" ] || { echo "Sign the AWS CLI in to account $ACCOUNT first."; exit 1; }

# The shared key: made once, never shown.
if ! aws secretsmanager describe-secret --secret-id "$KEY_SECRET" >/dev/null 2>&1; then
    aws secretsmanager create-secret --name "$KEY_SECRET" --description "Shared key the Time Capture app sends to $FN" \
        --secret-string "$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')" --tags Key=app,Value=lawdie-demos >/dev/null
    echo "Made the shared key in $KEY_SECRET."
fi
KEY_SHA256=$(aws secretsmanager get-secret-value --secret-id "$KEY_SECRET" --query SecretString --output text | tr -d '\n' | shasum -a 256 | cut -d' ' -f1)

# The role: read the Clio client and tokens, write the tokens back, write its own log. Nothing else.
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
    aws iam create-role --role-name "$ROLE" --assume-role-policy-document file://trust.json \
        --description "Runs $FN: Clio sign-in secrets and its own log only" >/dev/null
    echo "Made the role $ROLE."
    sleep 10
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name clio-time --policy-document file://role-policy.json
aws logs create-log-group --log-group-name "$LOGS" 2>/dev/null || true
aws logs put-retention-policy --log-group-name "$LOGS" --retention-in-days 30

ZIP=$(mktemp -d)/fn.zip
zip -j -q "$ZIP" handler.py
if aws lambda get-function --function-name "$FN" >/dev/null 2>&1; then
    aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$ZIP" >/dev/null
    aws lambda wait function-updated-v2 --function-name "$FN"
    aws lambda update-function-configuration --function-name "$FN" --runtime python3.12 --handler handler.handler --timeout 120 --memory-size 256 \
        --environment "Variables={KEY_SHA256=$KEY_SHA256}" >/dev/null
else
    for attempt in 1 2 3 4 5; do   # a new role takes a few seconds to be usable
        aws lambda create-function --function-name "$FN" --runtime python3.12 --architectures arm64 --handler handler.handler \
            --role "arn:aws:iam::$ACCOUNT:role/$ROLE" --timeout 120 --memory-size 256 --zip-file "fileb://$ZIP" \
            --environment "Variables={KEY_SHA256=$KEY_SHA256}" --tags app=lawdie-demos >/dev/null 2>&1 && break
        [ "$attempt" = 5 ] && { echo "The function could not be created."; exit 1; }
        sleep 5
    done
fi
aws lambda wait function-updated-v2 --function-name "$FN"
rm -f "$ZIP"

# The Function URL: open to the internet, and the handler refuses any call without the key.
if ! aws lambda get-function-url-config --function-name "$FN" >/dev/null 2>&1; then
    aws lambda create-function-url-config --function-name "$FN" --auth-type NONE >/dev/null
fi
aws lambda add-permission --function-name "$FN" --statement-id url-invoke --action lambda:InvokeFunctionUrl --principal '*' \
    --function-url-auth-type NONE >/dev/null 2>&1 || true
aws lambda add-permission --function-name "$FN" --statement-id url-invoke-function --action lambda:InvokeFunction --principal '*' \
    --invoked-via-function-url >/dev/null 2>&1 || true
URL=$(aws lambda get-function-url-config --function-name "$FN" --query FunctionUrl --output text)
echo "Deployed $FN at ${URL#https://}"

if [ "${1:-}" = "--env" ]; then
    ENV_FILE=../../.env
    touch "$ENV_FILE" && chmod 600 "$ENV_FILE"
    grep -v -e '^LAWDIE_CLIO_TIME_URL=' -e '^LAWDIE_CLIO_TIME_KEY=' "$ENV_FILE" > "$ENV_FILE.next" || true
    {
        cat "$ENV_FILE.next"
        echo "LAWDIE_CLIO_TIME_URL=$URL"
        echo "LAWDIE_CLIO_TIME_KEY=$(aws secretsmanager get-secret-value --secret-id "$KEY_SECRET" --query SecretString --output text | tr -d '\n')"
    } > "$ENV_FILE"
    rm -f "$ENV_FILE.next"
    echo "Wrote the URL and the key to .env (git-ignored)."
fi
