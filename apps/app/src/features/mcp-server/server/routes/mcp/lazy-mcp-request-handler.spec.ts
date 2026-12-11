import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';

import type { McpRequestHandler } from './mcp-request-handler';

const { createMcpRequestHandlerMock } = vi.hoisted(() => ({
  createMcpRequestHandlerMock:
    vi.fn<(crowi: Crowi) => McpRequestHandler | Promise<McpRequestHandler>>(),
}));

vi.mock('./mcp-request-handler', () => ({
  createMcpRequestHandler: createMcpRequestHandlerMock,
}));

const createHandler = (): McpRequestHandler => ({
  handle: vi.fn(),
  close: vi.fn().mockResolvedValue(undefined),
});

// The module retains the loaded handler at module level, so each test gets a
// fresh module instance instead of depending on release() to reset state.
const loadModule = () => {
  vi.resetModules();
  return import('./lazy-mcp-request-handler');
};

const flushMicrotasks = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

describe('lazy-mcp-request-handler', () => {
  const crowi = mock<Crowi>();

  beforeEach(() => {
    createMcpRequestHandlerMock.mockReset();
  });

  describe('getMcpRequestHandler', () => {
    it('creates the handler on the first call and returns the same one afterwards', async () => {
      const handler = createHandler();
      createMcpRequestHandlerMock.mockReturnValue(handler);
      const { getMcpRequestHandler } = await loadModule();

      const first = await getMcpRequestHandler(crowi);
      const second = await getMcpRequestHandler(crowi);

      expect(first).toBe(handler);
      expect(second).toBe(handler);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(1);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledWith(crowi);
    });

    it('shares one creation between concurrent first calls', async () => {
      createMcpRequestHandlerMock.mockImplementation(createHandler);
      const { getMcpRequestHandler } = await loadModule();

      const [a, b] = await Promise.all([
        getMcpRequestHandler(crowi),
        getMcpRequestHandler(crowi),
      ]);

      expect(a).toBe(b);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(1);
    });

    it('rejects when creation fails and retries on the next call', async () => {
      const handler = createHandler();
      createMcpRequestHandlerMock
        .mockImplementationOnce(() => {
          throw new Error('load failed');
        })
        .mockReturnValue(handler);
      const { getMcpRequestHandler } = await loadModule();

      await expect(getMcpRequestHandler(crowi)).rejects.toThrow('load failed');
      await expect(getMcpRequestHandler(crowi)).resolves.toBe(handler);
    });
  });

  describe('release', () => {
    it('closes the retained handler and makes the next call create a new one', async () => {
      const old = createHandler();
      const fresh = createHandler();
      createMcpRequestHandlerMock
        .mockReturnValueOnce(old)
        .mockReturnValueOnce(fresh);
      const { getMcpRequestHandler, release } = await loadModule();
      await getMcpRequestHandler(crowi);

      release();
      await flushMicrotasks();

      expect(old.close).toHaveBeenCalledTimes(1);
      await expect(getMcpRequestHandler(crowi)).resolves.toBe(fresh);
      expect(fresh.close).not.toHaveBeenCalled();
    });

    it('does nothing and does not throw when nothing is retained', async () => {
      const { release } = await loadModule();

      expect(() => release()).not.toThrow();
      expect(createMcpRequestHandlerMock).not.toHaveBeenCalled();
    });

    it('closes a handler only once across repeated releases', async () => {
      const handler = createHandler();
      createMcpRequestHandlerMock.mockReturnValue(handler);
      const { getMcpRequestHandler, release } = await loadModule();
      await getMcpRequestHandler(crowi);

      release();
      release();
      await flushMicrotasks();

      expect(handler.close).toHaveBeenCalledTimes(1);
    });

    it('does not leak an unhandled rejection when close() rejects', async () => {
      const handler: McpRequestHandler = {
        handle: vi.fn(),
        close: vi.fn().mockRejectedValue(new Error('close failed')),
      };
      createMcpRequestHandlerMock.mockReturnValue(handler);
      const { getMcpRequestHandler, release } = await loadModule();
      await getMcpRequestHandler(crowi);
      const onUnhandled = vi.fn();
      process.on('unhandledRejection', onUnhandled);

      try {
        release();
        await flushMicrotasks();
        await flushMicrotasks();
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(handler.close).toHaveBeenCalledTimes(1);
      expect(onUnhandled).not.toHaveBeenCalled();
    });

    it('closes a handler whose load was still in flight and does not keep it', async () => {
      const inFlight = createHandler();
      const fresh = createHandler();
      createMcpRequestHandlerMock
        .mockReturnValueOnce(inFlight)
        .mockReturnValueOnce(fresh);
      const { getMcpRequestHandler, release } = await loadModule();

      const pending = getMcpRequestHandler(crowi);
      release();
      await pending;
      await flushMicrotasks();

      expect(inFlight.close).toHaveBeenCalledTimes(1);
      await expect(getMcpRequestHandler(crowi)).resolves.toBe(fresh);
    });

    it('keeps a newer load retained when an older released load fails after it started', async () => {
      const handler = createHandler();
      let failFirstLoad: (reason: Error) => void = () => undefined;
      const firstLoad = new Promise<McpRequestHandler>((_, reject) => {
        failFirstLoad = reject;
      });
      createMcpRequestHandlerMock
        .mockReturnValueOnce(firstLoad)
        .mockReturnValue(handler);
      const { getMcpRequestHandler, release } = await loadModule();

      const failing = getMcpRequestHandler(crowi);
      await flushMicrotasks();
      release();
      const next = getMcpRequestHandler(crowi);
      await flushMicrotasks();
      failFirstLoad(new Error('load failed'));
      await expect(failing).rejects.toThrow('load failed');

      await expect(getMcpRequestHandler(crowi)).resolves.toBe(handler);
      await expect(next).resolves.toBe(handler);
      expect(createMcpRequestHandlerMock).toHaveBeenCalledTimes(2);
      expect(handler.close).not.toHaveBeenCalled();
    });
  });
});
