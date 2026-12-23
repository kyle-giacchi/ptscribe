import { act, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { releasePIIModel, scrubPII } from '@/services/ai/client/privacyFilter';
import { PIIScrubModal } from './PIIScrubModal';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/contexts/SettingsProvider', () => ({
  useSettings: () => ({ settings: { session: {} } }),
}));
vi.mock('@/services/ai/client/privacyFilter', () => ({
  resolvePiiModel: () => 'model',
  scrubPII: vi.fn(),
  releasePIIModel: vi.fn(),
}));

const TEXT = 'Seen by Rosalind today';
const props = { transcript: TEXT, onApply: vi.fn(), onClose: vi.fn() };

/** Start a deep scan, close the window, and return a function that finishes the scan. */
function scanThenClose() {
  let finish!: () => void;
  vi.mocked(scrubPII).mockReturnValue(
    new Promise((resolve) => {
      finish = () =>
        resolve({
          scrubbed: '',
          entityCount: 1,
          spans: [{ start: 8, end: 16, entity_group: 'PATIENT' }],
        });
    }),
  );
  const view = render(<PIIScrubModal {...props} open />);
  fireEvent.click(screen.getByRole('button', { name: /deep scan with ai/i }));
  fireEvent.click(screen.getByRole('button', { name: /continue in background/i }));
  expect(props.onClose).toHaveBeenCalledOnce();
  view.rerender(<PIIScrubModal {...props} open={false} />);
  return { ...view, finish: () => act(async () => finish()) };
}

describe('PIIScrubModal deep scan in the background', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps the result for when the window is reopened, and unloads the model', async () => {
    const { rerender, finish } = scanThenClose();
    await finish();
    expect(toast.success).toHaveBeenCalledOnce();
    expect(releasePIIModel).toHaveBeenCalledOnce();

    rerender(<PIIScrubModal {...props} open />);
    fireEvent.click(screen.getByRole('button', { name: /apply 1 redaction/i }));
    expect(props.onApply).toHaveBeenCalledWith('Seen by [PATIENT] today');
  });

  it('drops the result if the transcript was edited meanwhile', async () => {
    const { rerender, finish } = scanThenClose();
    rerender(<PIIScrubModal {...props} transcript={`${TEXT}, new edit`} open={false} />);
    await finish();
    rerender(<PIIScrubModal {...props} transcript={`${TEXT}, new edit`} open />);
    expect(screen.queryByRole('button', { name: /apply/i })).toBeNull();
    expect(screen.getByRole('button', { name: /deep scan with ai/i })).toBeEnabled();
  });

  it('says nothing once the page is gone', async () => {
    const { unmount, finish } = scanThenClose();
    unmount();
    await finish();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
