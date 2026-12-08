import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { api, prepareWorkspaceSidecar } from './api/client';

vi.mock('./api/client', () => ({ api: { projects: vi.fn(), aiSettings: vi.fn(), githubStatus: vi.fn() }, prepareWorkspaceSidecar: vi.fn().mockResolvedValue(true) }));
vi.mock('./auth/supabaseAuth', () => ({ isSupabaseAuthConfigured: () => false, signOutSupabase: vi.fn().mockResolvedValue(undefined), restoreSupabaseSession: vi.fn(), subscribeToDeepLinkAuth: vi.fn(), subscribeToSupabaseAuth: vi.fn() }));
vi.mock('./screens/AuthScreen', () => ({ AuthScreen: ({ onSignIn }: any) => <button onClick={() => onSignIn('person@example.test')}>Sign in</button> }));
vi.mock('./components/AppShell', () => ({ AppShell: ({ children }: any) => <main>{children}</main> }));
vi.mock('./screens/DashboardScreen', () => ({ DashboardScreen: ({ projects }: any) => <div>{projects.map((project: any) => <p key={project.id}>{project.name}</p>)}</div> }));
vi.mock('./screens/check/StartScreen', () => ({ StartScreen: () => <h1>What should Centinel check?</h1> }));
vi.mock('./screens/project/ProjectConversationScreen', () => ({ ProjectConversationScreen: ({ project }: { project: {name: string} }) => <h1>{project.name} conversation</h1> }));
vi.mock('./components/GithubConnectionPrompt', () => ({ GithubConnectionPrompt: () => null }));

describe('workspace metadata loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // These cases load the project workspace; the Start screen case clears the hash itself.
    window.location.hash = '#/dashboard';
    vi.mocked(api.projects).mockResolvedValue([{ id: 'project-1', name: 'Available project', description: '', workspacePath: '', createdAt: '', updatedAt: '' }]);
    vi.mocked(api.githubStatus).mockResolvedValue({ connected: false, login: null, message: '' });
  });
  it('opens the project workspace while optional Model Provider settings are still pending', async () => {
    vi.mocked(api.aiSettings).mockReturnValue(new Promise(() => {}));
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Available project')).toBeInTheDocument();
  });
  it('keeps project data usable when optional provider settings fail', async () => {
    vi.mocked(api.aiSettings).mockRejectedValue(new Error('Provider configuration unavailable'));
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Available project')).toBeInTheDocument();
    expect(screen.queryByText('Cannot connect to the local sidecar service.')).not.toBeInTheDocument();
  });
  it('prepares the local service again when Retry opens the workspace', async () => {
    vi.mocked(api.aiSettings).mockResolvedValue([]);
    render(<App />);

    await waitFor(() => expect(api.projects).toHaveBeenCalledTimes(1));
    vi.mocked(api.projects).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Available project')).toBeInTheDocument();
    expect(prepareWorkspaceSidecar).toHaveBeenCalledTimes(3);
  });
  it('opens the Start screen when no page is in the address', async () => {
    window.location.hash = '';
    vi.mocked(api.aiSettings).mockResolvedValue([]);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'What should Centinel check?' })).toBeInTheDocument();
  });
  it('redirects a retired saved Review address and a later Dynamic Testing address', async () => {
    window.location.hash = '#/review-activity?projectId=project-1&sessionId=review-1';
    vi.mocked(api.aiSettings).mockResolvedValue([]);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Available project conversation' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/project?projectId=project-1');
    window.location.hash = '#/dynamic-testing';
    expect(await screen.findByRole('heading', { name: 'What should Centinel check?' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/new-check');
  });
});
