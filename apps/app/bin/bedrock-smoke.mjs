// Opt-in. Run with Node 24 and --import ./bin/runtime/dev-esm-resolver.mjs.
import { mock } from 'node:test';
import { generateText, jsonSchema, streamText, tool } from 'ai';

import { buildModelKey } from '~/features/mastra/interfaces/model-key';
import { resolveMastraModel } from '~/features/mastra/server/services/ai-sdk-modules/resolve-mastra-model';
import { configManager } from '~/server/service/config-manager';
import { ConfigLoader } from '~/server/service/config-manager/config-loader';

async function check() {
  const [modelId, auth, streaming, mode = 'text'] = process.argv.slice(2);
  const key = process.env.AWS_BEARER_TOKEN_BEDROCK;
  if (
    !modelId ||
    !['key', 'iam'].includes(auth) ||
    !['0', '1'].includes(streaming) ||
    !['text', 'tool', 'image'].includes(mode) ||
    (auth === 'key' && !key)
  ) {
    throw new Error('Invalid selection');
  }
  const stream = streaming === '1';
  process.env.AI_PROVIDERS = JSON.stringify({
    bedrock: {
      enabled: true,
      bedrockSettings: { region: 'us-east-1', useIam: auth === 'iam' },
    },
  });
  process.env.AI_PROVIDER_API_KEYS = JSON.stringify(
    auth === 'key' ? { bedrock: key } : {},
  );
  process.env.AI_ALLOWED_MODELS = JSON.stringify([
    { provider: 'bedrock', modelId, isDefault: true },
  ]);
  process.env.AI_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS = 'true';
  const emptyDatabase = mock.method(
    ConfigLoader.prototype,
    'loadFromDB',
    async () => ({}),
  );
  try {
    await configManager.loadConfigs();
  } finally {
    emptyDatabase.mock.restore();
    delete process.env.AI_PROVIDER_API_KEYS;
  }
  const model = await resolveMastraModel(buildModelKey('bedrock', modelId));
  if (model.modelId !== modelId) throw new Error('Unexpected model');
  const request = globalThis.fetch;
  const expected = modelId.startsWith('runtime/')
    ? 'https://bedrock-runtime.us-east-1.amazonaws.com'
    : 'https://bedrock-mantle.us-east-1.api.aws';
  let callsSent = 0;
  globalThis.fetch = (url, init) => {
    const signed =
      new Headers(init?.headers)
        .get('authorization')
        ?.startsWith('AWS4-HMAC-SHA256 ') ?? false;
    if (
      new URL(url).origin !== expected ||
      signed !== (auth === 'iam') ||
      init.redirect !== 'error' ||
      ++callsSent > 1
    )
      throw new Error('Unexpected destination or authentication');
    return request(url, init);
  };
  try {
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQUlEQVR4nO3OQQ0AMBAEofNvupWx8yBBAHf3YvYDISEhoZj9QEhISChmPxASEhKK2Q+EhISEYvYDISEhoZj9oB368AX3eWaj93YAAAAASUVORK5CYII=',
      'base64',
    );
    const toolTask = mode === 'tool';
    const prompt = toolTask
      ? 'Use the locate tool now. Call it exactly once with {"city":"Paris"}. Do not respond in text.'
      : 'Reply only OK.';
    const args = {
      model,
      maxOutputTokens: toolTask ? 512 : 160,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(45_000),
      messages: [
        {
          role: 'user',
          content:
            mode === 'image'
              ? [
                  {
                    type: 'text',
                    text: 'Reply in one word with the main color shown.',
                  },
                  { type: 'image', image, mediaType: 'image/png' },
                ]
              : prompt,
        },
      ],
      ...(toolTask
        ? {
            tools: {
              locate: tool({
                description: 'Locate a city',
                inputSchema: jsonSchema({
                  type: 'object',
                  properties: { city: { type: 'string' } },
                  required: ['city'],
                  additionalProperties: false,
                }),
              }),
            },
          }
        : {}),
    };
    let text = '';
    const calls = [];
    if (stream) {
      const result = streamText({ ...args, onError: () => {} });
      for await (const event of result.fullStream) {
        if (event.type === 'error') throw event.error;
        if (event.type === 'text-delta') text += event.text;
        if (event.type === 'tool-call') calls.push(event);
      }
    } else {
      const result = await generateText(args);
      text = result.text;
      calls.push(...result.toolCalls);
    }
    if (toolTask) {
      if (
        calls.length !== 1 ||
        !calls[0].toolCallId ||
        calls[0].toolName !== 'locate' ||
        calls[0].input.city !== 'Paris'
      )
        throw new Error('Unexpected tool proposal');
    } else if (
      !(mode === 'image' ? /\bblue\b/i : /\bok\b/i).test(text) ||
      text.includes('<reasoning>')
    ) {
      throw new Error('Unexpected text');
    }
    if (callsSent !== 1) throw new Error('Unexpected request count');
  } finally {
    globalThis.fetch = request;
  }
}
check()
  .then(() => process.stdout.write('Bedrock check passed\n'))
  .catch((error) => {
    process.stderr.write(
      `Bedrock check failed ${error.name} ${error.statusCode ?? ''}\n`,
    );
    process.exitCode = 1;
  });
