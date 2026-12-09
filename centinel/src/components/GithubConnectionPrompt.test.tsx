import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { openExternalUrl } from '../utils/openExternalUrl';
import { GithubConnectionPrompt } from './GithubConnectionPrompt';

vi.mock('../api/client', () => ({ api: { startIntegration: vi.fn(), githubDeviceStatus: vi.fn() } }));
vi.mock('../utils/openExternalUrl', () => ({ openExternalUrl: vi.fn() }));

describe('GithubConnectionPrompt', () => {
  it('explains that repository access is optional after GitHub account sign-in', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<GithubConnectionPrompt isOpen onClose={onClose} />);

    expect(screen.getByRole('dialog', { name: 'Connect GitHub repositories' })).toBeInTheDocument();
    expect(screen.getByText(/signed in with GitHub/i)).toBeInTheDocument();
    expect(screen.getByText(/optional and requests repository access separately/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows the GitHub device code when the installed app has no client secret', async () => {
    const user = userEvent.setup();
    vi.mocked(api.startIntegration).mockResolvedValue({ authorizeUrl: 'https://github.com/login/device', state: 'a'.repeat(48), userCode: 'ABCD-1234', expiresAt: '2026-12-09T03:15:00Z' });
    vi.mocked(api.githubDeviceStatus).mockResolvedValue({ status: 'pending', message: null });
    vi.mocked(openExternalUrl).mockResolvedValue(true);
    render(<GithubConnectionPrompt isOpen onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Connect GitHub/ }));

    expect(await screen.findByText('ABCD-1234')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Enter this code on GitHub' })).toBeInTheDocument();
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/login/device');
    expect(screen.getByRole('button', { name: /Get a new code/ })).toBeInTheDocument();
  });
});
