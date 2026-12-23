import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pipelineMock = vi.fn();
const cacheWritesSettledMock = vi.fn();

vi.mock('@huggingface/transformers', () => ({
  pipeline: (...args: unknown[]) => pipelineMock(...args),
}));
vi.mock('./transformersEnv', () => ({ loadOrtRuntime: async () => {} }));
vi.mock('./modelCache', () => ({ cacheWritesSettled: () => cacheWritesSettledMock() }));

const preload = () =>
  self.onmessage!({ data: { id: 1, type: 'preload', model: 'x' } } as MessageEvent);

describe('whisper.worker', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetModules();
    pipelineMock.mockReset().mockResolvedValue({});
    cacheWritesSettledMock.mockReset().mockResolvedValue(undefined);
    postSpy = vi.spyOn(self, 'postMessage').mockImplementation(() => {});
    await import('./whisper.worker');
  });

  afterEach(() => {
    postSpy.mockRestore();
    delete (navigator as unknown as Record<string, unknown>).gpu;
  });

  it('loads on the CPU even when a GPU adapter is offered', async () => {
    Object.defineProperty(navigator, 'gpu', {
      value: { requestAdapter: async () => ({}) },
      configurable: true,
    });

    await preload();

    expect(pipelineMock).toHaveBeenCalledTimes(1);
    expect(pipelineMock.mock.calls[0][2]).toMatchObject({ device: 'wasm' });
  });

  it('posts the preload result only after the model cache writes settle', async () => {
    let settle!: () => void;
    cacheWritesSettledMock.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)));

    const done = preload();
    await vi.waitFor(() => expect(cacheWritesSettledMock).toHaveBeenCalled());
    expect(postSpy).not.toHaveBeenCalled();

    settle();
    await done;
    expect(postSpy).toHaveBeenCalledWith({ id: 1, type: 'result', text: '' });
  });
});
