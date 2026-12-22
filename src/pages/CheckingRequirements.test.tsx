import { expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/contexts/SettingsProvider', () => ({
  useSettings: () => ({ settings: {}, updateFirstRun: vi.fn() }),
}));
vi.mock('@/services/ai/client/localWhisper', () => ({
  whisperLoader: { onProgress: () => () => {}, ensureReady: () => new Promise(() => {}) },
  LOCAL_WHISPER_DEFAULT_MODEL: 'whisper-tiny.en',
}));

import { CheckingRequirements } from './CheckingRequirements';

it('releases the mic when permission is granted after leaving the page', async () => {
  let grant!: (stream: unknown) => void;
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: () => new Promise((resolve) => (grant = resolve)) },
    configurable: true,
  });
  const stop = vi.fn();
  const { unmount } = render(
    <MemoryRouter>
      <CheckingRequirements />
    </MemoryRouter>,
  );
  unmount();
  await act(async () => grant({ getTracks: () => [{ stop }] }));
  expect(stop).toHaveBeenCalledOnce();
});
