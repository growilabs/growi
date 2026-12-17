# Amazon Bedrock for GROWI chat

## Set up the provider

1. In **AI Settings**, enable AI features. Open the **Amazon Bedrock** tab and enable the provider.
2. Enter the AWS region, for example `us-east-1`. This field accepts region names only. The server constructs the regional Runtime or Mantle endpoint.
3. Choose one authentication method for the provider. Both endpoints use that choice.
   - For a Bedrock API key, leave SigV4 off and enter the key in the password field. A blank field preserves an existing key. The admin API reports only whether a key is present.
   - Turn on **Sign requests with AWS credentials (SigV4)** to use the server's AWS SDK credential chain, including a local profile or an assigned workload role. Stored keys are ignored in this mode. Grant model access to the identity used by the server. All wiki users allowed to use AI share that access through the configured model list.
4. Add models, choose one default across all providers and click **Update**. The input suggests examples and accepts your own IDs. The selector in chat lists models allowed by the administrator.

## Model IDs

The admin field uses `service/operation/model-id`. GROWI removes the two routing segments before sending the AWS ID. In the chat API, use the complete key returned by `GET /_api/v3/mastra/models`, including its `bedrock/` provider prefix. Choose an ID available in your region and account.

| Service | API | Model setting |
| --- | --- | --- |
| Runtime | InvokeModel / InvokeModelWithResponseStream | `runtime/invoke/us.anthropic.claude-haiku-4-5-20251001-v1:0` |
| Runtime | Converse / ConverseStream | `runtime/converse/us.amazon.nova-lite-v1:0` |
| Runtime | Chat Completions | `runtime/chat/openai.gpt-oss-20b-1:0` |
| Runtime | Responses | `runtime/responses/us.openai.gpt-5.4` |
| Runtime | Messages | `runtime/messages/us.anthropic.claude-haiku-4-5-20251001-v1:0` |
| Mantle | Chat Completions | `mantle/chat/openai.gpt-oss-20b` |
| Mantle | Responses | `mantle/responses/openai.gpt-oss-20b` |
| Mantle | Messages | `mantle/messages/anthropic.claude-haiku-4-5` |

For image input on Chat Completions or Responses, try `us.openai.gpt-5.4` on Runtime or `openai.gpt-5.4` on Mantle. Keep the API prefix in the model field. Mantle automatically uses `/openai/v1` for hosted GPT-5 and GPT-6 models. GPT-OSS uses `/v1` on Mantle and accepts text only.

Text replies support both regular and streamed inference. The existing Mastra agent owns wiki tool execution and viewer permissions. The adapter translates tool definitions, calls and results. Responses requests disable storage. The wiki's own conversation history still applies.

The native Invoke path builds Claude and Nova request bodies. Use Converse or a vendor-compatible operation for other families. For a supported vision model the sidebar lets you attach one inline PNG, JPEG, WebP or GIF up to 3 MiB per message. Changing models discards the pending image. GPT-OSS examples are text only. Remote image URLs are rejected. Model capabilities, including tool support, vary by model and API.

## Environment configuration

Here is a two-endpoint example using IAM. The API key setting is unnecessary.

```sh
AI_ENABLED=true
AI_PROVIDERS='{"bedrock":{"enabled":true,"bedrockSettings":{"region":"us-east-1","useIam":true}}}'
AI_ALLOWED_MODELS='[{"provider":"bedrock","modelId":"runtime/converse/us.amazon.nova-lite-v1:0","isDefault":true},{"provider":"bedrock","modelId":"mantle/chat/openai.gpt-oss-20b"}]'
```

For key authentication, set `useIam` to `false` and include the `bedrock` entry in the secret JSON object supplied via `AI_PROVIDER_API_KEYS`. For a local shell with the Bedrock key already exported, the following builds that object without printing the value.

```sh
export AI_PROVIDER_API_KEYS="$(node -e 'const key=process.env.AWS_BEARER_TOKEN_BEDROCK; if(!key) process.exit(1); process.stdout.write(JSON.stringify({...JSON.parse(process.env.AI_PROVIDER_API_KEYS || "{}"),bedrock:key}))')"
```

Saved provider settings override environment values as a whole. Set `AI_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS=true` to lock connection settings to the environment. The allowed model list remains editable. Clients updating the full `providers` section must include a `bedrock` slot, even when it is disabled. The section can still be omitted for updates to the model list alone.

## Verify the setup

Run from `apps/app` after building the workspace dependencies. The local tests use synthetic inputs. The browser regression runs with AI enabled and an authenticated admin session.

```sh
pnpm vitest run llm-providers/bedrock.spec ProviderPanel.spec ChatSidebar/ChatSidebar.spec
pnpm playwright test --project=chromium bedrock-image.spec
```

Each command below sends one billable synthetic request to AWS in `us-east-1`. Arguments are the model setting, `key` or `iam`, `0` for regular output or `1` for streaming, and `text`, `image` or `tool`. The script uses a temporary in-process environment configuration and an empty database stub. It reads no wiki pages and executes no tools. The key case reads `AWS_BEARER_TOKEN_BEDROCK` for this check.

```sh
node --import ./bin/runtime/dev-esm-resolver.mjs bin/bedrock-smoke.mjs runtime/converse/us.amazon.nova-lite-v1:0 key 0 image
node --import ./bin/runtime/dev-esm-resolver.mjs bin/bedrock-smoke.mjs mantle/messages/anthropic.claude-haiku-4-5 iam 1 tool
```

See the AWS references for [InvokeModel](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_InvokeModel.html), [Converse](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html), [Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html), [Responses](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-responses-api.html) and [Messages](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-messages-api.html).
