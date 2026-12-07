import { describe, expect, it, vi } from 'vitest';
import { CONVERSATION_MAX_ATTEMPTS, conversationReplyReadable, normalizeConversationReply, readableConversationReplies } from '../../src/conversation/plan.js';
import { runModelOperation } from '../../src/review/retry.js';
import type { StaticAnalysisModelProvider } from '../../src/review/types.js';

const good = { action: 'clarify', reply: 'Which page should I open?', citations: [], scope: [], claims: [], questionOptions: [], executionIntent: null };
const settings = { provider: 'mimo', apiFormat: 'openai-compatible', model: 'mimo-v2.6-flash' } as never;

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
