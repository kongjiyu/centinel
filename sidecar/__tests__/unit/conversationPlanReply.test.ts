import { describe, expect, it, vi } from 'vitest';
import { CONVERSATION_CONTEXT_LIMIT, CONVERSATION_MAX_ATTEMPTS, conversationModelRequest, conversationReplyReadable, measureConversationContext, normalizeConversationReply, readableConversationReplies } from '../../src/conversation/plan.js';
import { findSavedCheckReference, projectCheckInventory } from '../../src/conversation/projectContext.js';
import type { ConversationRequest } from '../../src/conversation/types.js';
import { runModelOperation } from '../../src/review/retry.js';
import type { StaticAnalysisModelProvider } from '../../src/review/types.js';

const good = { action: 'clarify', reply: 'Which page should I open?', citations: [], scope: [], claims: [], questionOptions: [], executionIntent: null };
const settings = { provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.6-flash' } as never;

describe('project conversation provider context', () => {
  it('uses saved states for project-scoped Check links and retains unlinked runs', () => {
    const project = { id: 'project', name: 'Store', description: null };
    const checks = projectCheckInventory([{ id: 'review', status: 'cancelled' }, { id: 'standalone', status: 'queued' }],
      [{ id: 'browser', stage: 'completed' }], [
        { id: 'local', reviewId: 'review', autoTestId: 'browser' },
        { id: 'foreign', reviewId: 'other-project-review' },
      ], [{ id: 'chat', reviewId: 'review', autoTestId: null }]);
    expect(checks).toEqual([
      { id: 'local', code: ['review', 'cancelled'], browser: ['browser', 'completed'] },
      { id: 'request-chat', code: ['review', 'cancelled'] },
      { id: 'saved-review-standalone', code: ['standalone', 'queued'] },
    ]);
    expect(findSavedCheckReference({ project, checks }, 'browser-turn-browser')).toEqual({ autoTestId: 'browser' });
    expect(findSavedCheckReference({ project, checks }, 'foreign')).toBeUndefined();
  });

  it('measures nine turns and complete Check inventories against the text budget', () => {
    const project = { id: 'project', name: 'Sample Shop', description: 'A checkout test project.' };
    const record = { projectId: project.id, input: { text: 'What did we check?', mode: 'both' } } as ConversationRequest;
    const earlierTurns = Array.from({ length: 9 }, (_, index) => ({
      id: 'conversation:' + index, hash: '0'.repeat(64), text: JSON.stringify({ request: 'a'.repeat(500), reply: 'b'.repeat(500) }),
    }));
    const count = (checks: number, evidenceCharacters: number) => {
      const reviews = Array.from({ length: checks }, (_, index) => ({
        id: `12345678-1234-5678-9012-${String(index).padStart(12, '0')}`, status: 'completed',
      }));
      const inventory = projectCheckInventory(reviews, [], [], []);
      const request = conversationModelRequest(record, [{ id: 'artifact:sample', hash: 'hash', text: 'c'.repeat(evidenceCharacters) }],
        earlierTurns, { projectContext: { project, checks: inventory } });
      expect(JSON.parse(request.prompt)).toMatchObject({ project, savedChecks: inventory, earlierTurns });
      return measureConversationContext(request, inventory.length, earlierTurns.length, 0);
    };
    const moderate = count(50, 5000);
    const heavy = count(250, 20_000);
    expect(moderate).toMatchObject({ checks: 50, historyTurns: 9, images: 0, limitCharacters: 64_000 });
    expect(moderate.characters).toBeLessThan(CONVERSATION_CONTEXT_LIMIT);
    expect(heavy.characters).toBeGreaterThan(CONVERSATION_CONTEXT_LIMIT);
    console.info('Conversation prompt fixture measurements', { moderate, heavy });
  });
});

describe('conversation reply readability (alpha finding, 6 Dec 2026)', () => {
  it('reads null list fields as empty lists and rejects replies without required fields', () => {
    expect(conversationReplyReadable(normalizeConversationReply({ ...good, citations: null, scope: null }))).toBe(true);
    expect(conversationReplyReadable({ ...good, reply: '' })).toBe(false);
    expect(conversationReplyReadable({ ...good, action: 'run' })).toBe(false);
    expect(conversationReplyReadable({ response: good })).toBe(false);
  });

  it('sends one repair request after an unreadable reply and keeps the readable one', async () => {
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>()
      .mockResolvedValueOnce({ result: { response: good }, usage: { inputTokens: 10, outputTokens: 5 }, settings })
      .mockResolvedValueOnce({ result: good, usage: { inputTokens: 10, outputTokens: 5 }, settings });
    const attempts: string[] = [];
    const result = await runModelOperation({ reviewId: 'r', projectId: 'p', stage: 'conversation_plan', systemPrompt: 's', prompt: 'p' },
      readableConversationReplies({ analyze }), { reviewId: 'r', projectId: 'p', stage: 'conversation_plan', provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.6-flash', maxAttempts: CONVERSATION_MAX_ATTEMPTS,
        sleep: async () => {}, onAttempt: attempt => { attempts.push(attempt.outcome); } } as never);
    expect(result.result.result).toEqual(good);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(analyze.mock.calls[1][0].repair).toBe(true);
    expect(attempts).toEqual(['malformed_response', 'success']);
  });

  it('stops after the repair request is also unreadable', async () => {
    const analyze = vi.fn<StaticAnalysisModelProvider['analyze']>().mockResolvedValue({ result: { reply: 'cut off' }, settings });
    await expect(runModelOperation({ reviewId: 'r', projectId: 'p', stage: 'conversation_plan', systemPrompt: 's', prompt: 'p' },
      readableConversationReplies({ analyze }), { reviewId: 'r', projectId: 'p', stage: 'conversation_plan', provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.6-flash', maxAttempts: CONVERSATION_MAX_ATTEMPTS, sleep: async () => {} } as never))
      .rejects.toBeTruthy();
    expect(analyze).toHaveBeenCalledTimes(2);
  });
});
