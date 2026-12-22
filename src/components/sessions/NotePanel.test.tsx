import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Note, Patient } from '@/types';
import { NotePanel } from './NotePanel';

describe('NotePanel', () => {
  it('says when a signed note is out of date', () => {
    render(
      <MemoryRouter>
        <NotePanel
          patient={{ id: 'p1' } as Patient}
          note={{ id: 'n1', sections: [], finalized: true } as unknown as Note}
          template={undefined}
          isStale
          onSectionChange={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Out of date/)).toBeTruthy();
  });
});
