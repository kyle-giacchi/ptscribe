import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Settings } from './Settings';

let mockUser: { orgId: string | null; role: string };
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: mockUser }) }));
vi.mock('@/pages/OrgSettings', () => ({ OrgSettings: () => <div>org panel</div> }));
// Non-owners fall back to the Profile tab; stub its cards so no providers are needed.
vi.mock('@/components/settings/IOSInstallBanner', () => ({ IOSInstallBanner: () => null }));
vi.mock('@/components/settings/ClinicianProfileCard', () => ({
  ClinicianProfileCard: () => null,
}));
vi.mock('@/components/settings/AppearanceCard', () => ({ AppearanceCard: () => null }));
vi.mock('@/components/settings/AccountPlanCard', () => ({ AccountPlanCard: () => null }));

function renderTab() {
  render(
    <MemoryRouter initialEntries={['/settings/organization']}>
      <Routes>
        <Route path="/settings/:tab" element={<Settings />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Organization tab', () => {
  it('is shown to the organization owner', () => {
    mockUser = { orgId: 'org-1', role: 'owner' };
    renderTab();
    expect(screen.getByRole('button', { name: 'Organization' })).toBeInTheDocument();
    expect(screen.getByText('org panel')).toBeInTheDocument();
  });

  it.each([
    { orgId: 'org-1', role: 'admin' },
    { orgId: null, role: 'owner' }, // personal account
  ])('is hidden for %o', (user) => {
    mockUser = user;
    renderTab();
    expect(screen.queryByRole('button', { name: 'Organization' })).not.toBeInTheDocument();
    expect(screen.queryByText('org panel')).not.toBeInTheDocument();
  });
});
