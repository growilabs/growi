import { generateText, streamText } from 'ai';

import { resolveBedrockModel } from './bedrock';
import { getApiKey, getProviderSettings } from './config';

vi.mock('./config', () => ({
  getApiKey: vi.fn(),
  getProviderSettings: vi.fn(),
}));

const base = 'https://bedrock-runtime.us-west-2.amazonaws.com';
const mantle = 'https://bedrock-mantle.us-west-2.api.aws';
const transport = vi.fn<typeof globalThis.fetch>();
const key = crypto.randomUUID();
const region = 'us-west-2';
const token = crypto.randomUUID();

const configure = (useIam: boolean) => {
  vi.mocked(getProviderSettings).mockReturnValue({
    enabled: true,
    bedrockSettings: { region, useIam },
  });
  vi.mocked(getApiKey).mockReturnValue(key);
};

beforeEach(() => {
  vi.clearAllMocks();
  transport.mockReset();
  vi.stubGlobal('fetch', transport);
  vi.stubEnv('AWS_PROFILE', undefined);
  vi.stubEnv('AWS_ACCESS_KEY_ID', crypto.randomUUID());
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', crypto.randomUUID());
  vi.stubEnv('AWS_SESSION_TOKEN', token);
  configure(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Amazon Bedrock', () => {
  it.each([
    [
      'runtime/invoke/anthropic.fixture:0',
      `${base}/model/anthropic.fixture%3A0/invoke`,
    ],
    [
      'runtime/converse/amazon.test:0',
      `${base}/model/amazon.test%3A0/converse`,
    ],
    ['runtime/chat/openai.model', `${base}/openai/v1/chat/completions`],
    ['runtime/responses/openai.model', `${base}/openai/v1/responses`],
    ['runtime/messages/anthropic.model', `${base}/anthropic/v1/messages`],
    ['mantle/chat/openai.model', `${mantle}/v1/chat/completions`],
    ['mantle/responses/openai.model', `${mantle}/v1/responses`],
    ['mantle/responses/openai.gpt-5.4', `${mantle}/openai/v1/responses`],
    [
      'mantle/chat/openai.gpt-6.2-astra',
      `${mantle}/openai/v1/chat/completions`,
    ],
    ['mantle/messages/anthropic.model', `${mantle}/anthropic/v1/messages`],
  ])('sends %s to the regional endpoint with either credential', async (id, expected) => {
    const message = { role: 'assistant', content: 'OK' };
    const data = {
      output: id.includes('/responses/')
        ? [{ type: 'message', content: [{ text: 'OK' }] }]
        : { message: { content: [{ text: 'OK' }] } },
      choices: [{ message, index: 0, finish_reason: 'stop' }],
      status: 'completed',
      content: [{ type: 'text', text: 'OK' }],
      stop_reason: 'end_turn',
      stopReason: 'end_turn',
    };
    transport.mockImplementation(async () => Response.json(data));
    const run = async (iam: boolean) => {
      configure(iam);
      const model = await resolveBedrockModel(id);
      const result = await generateText({
        model,
        prompt: 'Say OK',
        maxRetries: 0,
        maxOutputTokens: 60,
        headers: { authorization: 'ignored', 'x-api-key': 'ignored' },
      });
      expect(result.text).toBe('OK');
    };
    await run(false);
    await run(true);
    expect(transport).toHaveBeenCalledTimes(2);
    const [plain, signed] = transport.mock.calls;
    expect(plain[0]).toBe(expected);
    expect(signed[0]).toBe(expected);
    expect(signed[1]?.body).toBe(plain[1]?.body);
    expect(signed[1]?.redirect).toBe('error');
    const headers = new Headers(plain[1]?.headers);
    if (id.includes('/messages/')) {
      expect(headers.get('x-api-key')).toBe(key);
      expect(headers.has('authorization')).toBe(false);
    } else {
      expect(headers.get('authorization')).toBe(`Bearer ${key}`);
      expect(headers.has('x-api-key')).toBe(false);
    }
    const aws = new Headers(signed[1]?.headers);
    expect(aws.get('authorization')).toContain(
      `/us-west-2/${id.startsWith('runtime/') ? 'bedrock' : 'bedrock-mantle'}/aws4_request`,
    );
    expect(aws.get('x-amz-security-token')).toBe(token);
    expect(aws.has('x-api-key')).toBe(false);
    if (id.includes('/responses/'))
      expect(JSON.parse(String(signed[1]?.body))).toMatchObject({
        store: false,
        max_output_tokens: 60,
      });
  });

  it('never implicitly tries IAM or permits a custom signing host', async () => {
    const id = 'runtime/chat/example';
    vi.mocked(getApiKey).mockReturnValue(undefined);
    await expect(resolveBedrockModel(id)).rejects.toThrow(/key/i);
    configure(true);
    await expect(resolveBedrockModel('mantle/converse/model')).rejects.toThrow(
      /model/i,
    );
    vi.mocked(getProviderSettings).mockReturnValue({
      enabled: true,
      bedrockSettings: { region: 'us-west-2.example.com', useIam: true },
    });
    await expect(resolveBedrockModel(id)).rejects.toThrow(/region/i);
    expect(transport).not.toHaveBeenCalled();
  });

  it('streams SSE text without the model reasoning prefix', async () => {
    const id = 'runtime/chat/openai.gpt-oss-20b-1:0';
    const events = ['<reas', 'oning>hidden</reasoning>', 'visible'].map(
      (content) => ({
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      }),
    );
    transport.mockResolvedValue(
      new Response(
        `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`,
      ),
    );
    const result = streamText({
      model: await resolveBedrockModel(id),
      prompt: 'Hello',
      maxRetries: 0,
    });
    expect(await result.text).toBe('visible');
  });

  it('returns errors without exposing the upstream body', async () => {
    const sentinel = crypto.randomUUID();
    transport.mockResolvedValue(new Response(sentinel, { status: 429 }));
    const request = generateText({
      model: await resolveBedrockModel('mantle/chat/id'),
      prompt: 'Hi',
      maxRetries: 0,
    });
    await expect(request).rejects.toMatchObject({ statusCode: 429 });
    await expect(request).rejects.not.toThrow(sentinel);
  });
});
