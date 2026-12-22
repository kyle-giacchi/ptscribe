import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { TranscriptPanel } from './TranscriptPanel';

const base = {
  transcript: 'hello world',
  clips: [],
  transcribing: false,
  hasUserEdits: false,
  hasT2Transcript: true,
  hasT3Transcript: false,
  totalDurationSec: 60,
  collapsed: false,
  onCollapse: () => {},
  onChange: () => {},
  onCommit: () => {},
  onCreateTranscript: () => {},
  onRevertToLocal: () => {},
};

describe('TranscriptPanel typing into an empty transcript', () => {
  it('saves a paste at once and keeps the box open', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<TranscriptPanel {...base} transcript="" onCommit={onCommit} />);
    const box = screen.getByPlaceholderText(/paste in a transcript/i);
    fireEvent.input(box, { target: { value: 'pasted' }, inputType: 'insertFromPaste' });
    rerender(<TranscriptPanel {...base} transcript="pasted" onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(box).toBeInTheDocument();
  });
});

describe('TranscriptPanel Improve-with-AI in demo mode', () => {
  it('shows a disabled Improve button with a demo tooltip when cloudDisabledReason is set', () => {
    render(
      <TranscriptPanel
        {...base}
        canImproveWithAI
        cloudDisabledReason="Cloud transcription is disabled in demo mode."
      />,
    );
    const btn = screen.getByRole('button', { name: /improve/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', 'Cloud transcription is disabled in demo mode.');
  });
});
