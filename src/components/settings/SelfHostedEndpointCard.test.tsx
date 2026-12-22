import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SelfHostedEndpointCard } from './SelfHostedEndpointCard';

const updateAi = vi.fn();
vi.mock('@/contexts/SettingsProvider', () => ({
  useSettings: () => ({ settings: { ai: { generation: { provider: 'network' } } }, updateAi }),
}));
vi.mock('@/services/ai/client/openaiCompat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/ai/client/openaiCompat')>()),
  testConnection: vi.fn(async () => ({ ok: true, models: ['m1'] })),
}));

beforeEach(() => updateAi.mockClear());

async function pickModel() {
  render(<SelfHostedEndpointCard provider="network" />);
  fireEvent.change(screen.getByPlaceholderText('https://llm.clinic.internal'), {
    target: { value: 'https://llm.example' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'm1' } });
}

it('saves a new network endpoint only after the clinician confirms the server', async () => {
  await pickModel();
  expect(screen.getByRole('alert')).toHaveTextContent('https://llm.example');
  expect(updateAi).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Yes, use this server' }));
  expect(updateAi.mock.calls[0][0].generation.endpoints.network).toMatchObject({
    baseUrl: 'https://llm.example',
    model: 'm1',
  });
});

it('drops the pending confirmation when the URL changes', async () => {
  await pickModel();
  fireEvent.change(screen.getByPlaceholderText('https://llm.clinic.internal'), {
    target: { value: 'https://other.example' },
  });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(updateAi).not.toHaveBeenCalled();
});
