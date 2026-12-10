import { useId, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { api } from '../../api/client';
import { checkReference, rememberAcknowledgedRequest } from '../../check/conversation';
import type { CheckRecord } from '../../check/types';
import { readPrefs } from '../../check/projectPrefs';
import { asksWhichSavedCheck, fullCheckFocus, isCheckModeQuestion } from '../../../../sidecar/src/conversation/intent';
import type { ConversationQuestion as SavedQuestion, ConversationRequest } from '../../check/conversationTypes';

type AnswerChoice = { kind: 'option'; selectedOption: number } | { kind: 'custom'; text: string };

function currentQuestion(request: ConversationRequest, supplied?: SavedQuestion, fallbackOptions?: string[]): SavedQuestion | undefined {
  if (supplied) return supplied;
  if (request.pendingQuestionId) return request.questions?.find(question => question.id === request.pendingQuestionId && !question.answer);
  if (request.state === 'completed' && request.action === 'clarify' && request.selectedOption === undefined && request.reply) {
    return { id: request.id, createdAt: request.updatedAt, text: request.reply, options: fallbackOptions ?? request.questionOptions ?? [] };
  }
  return undefined;
}

export function ConversationQuestion({ request, question, options, deadlineAt, onAnswered, onFullCheck, savedChecks = [] }: {
  request: ConversationRequest;
  question?: SavedQuestion;
  /** Compatibility for request rows saved before question identities were added. */
  options?: string[];
  deadlineAt?: number;
  savedChecks?: CheckRecord[];
  onAnswered?: (updated: ConversationRequest) => void;
  onFullCheck?: (focus: string) => Promise<void>;
}) {
  const id = useId();
  const active = useMemo(() => currentQuestion(request, question, options), [request, question, options]);
  const [choice, setChoice] = useState<string>('');
  const [custom, setCustom] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!active || active.answer || active.skippedAt) return null;
  const choices = active.options;
  const checkModeQuestion = isCheckModeQuestion(active.text, choices);
  const customSelected = !checkModeQuestion && choice === 'custom';
  const canSend = customSelected ? !!custom.trim() : /^option:\d+$/.test(choice) && Number(choice.slice(7)) < choices.length;
  const secondsRemaining = deadlineAt === undefined ? undefined : Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000));
  const send = async (answer: AnswerChoice) => {
    setSaving(true);
    setError(null);
    try {
      const focus = answer.kind === 'custom' && !request.input.replyToTurnId ? fullCheckFocus(answer.text) : undefined;
      if (focus !== undefined && onFullCheck) {
        await onFullCheck(focus);
        return;
      }
      const selected = answer.kind === 'custom' && asksWhichSavedCheck(active.text)
        ? savedChecks.find(check => check.projectId === request.projectId && (check.reviewId || check.autoTestId)
          && check.id.toLowerCase() === answer.text.trim().toLowerCase()) : undefined;
      const updated = await api.answerConversationQuestion(request.projectId, request.id, {
        revision: request.revision,
        questionId: active.id,
        answer,
        ...(selected && { checkReference: checkReference(selected) }),
        askFirst: readPrefs(request.projectId).mode === 'ask',
      });
      const saved = updated.questions?.find(item => item.id === active.id)?.answer;
      if (updated.id !== request.id || !saved) throw new Error('The answer was not acknowledged.');
      if (updated.ownerId === sessionStorage.getItem('centinel:supabase-user-id')) rememberAcknowledgedRequest(request.projectId, updated);
      onAnswered?.(updated);
    } catch {
      setError('The answer could not be saved. Refresh and try again.');
    } finally { setSaving(false); }
  };

  const prompt = active.text.trim().replace(/^I can [^?\n]+, but I need one detail:\s+([a-z])([^\n]+\?)$/i,
    (_, first: string, rest: string) => first.toUpperCase() + rest);
  return <form className="pc-card pc-chat-card pc-question-panel" role="region" aria-labelledby={`${id}-question`}
    onSubmit={event => {
      event.preventDefault();
      if (saving || !canSend) return;
      void send(customSelected ? { kind: 'custom', text: custom } : { kind: 'option', selectedOption: Number(choice.slice('option:'.length)) });
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement) || event.target.type !== 'radio') return;
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }}>
    <div id={`${id}-question`} className="pc-markdown pc-question-copy">
      <ReactMarkdown skipHtml disallowedElements={['img']} components={{ a: ({ children }) => <span>{children}</span> }}>{prompt}</ReactMarkdown>
    </div>
    <fieldset className="pc-question-answer-list" disabled={saving}>
      <legend className="ck-visually-hidden">Choose an answer</legend>
      {choices.map((option, index) => <label className="pc-question-answer-choice" key={`${active.id}:${index}`}>
        <input type="radio" name={`${id}-answer`} value={`option:${index}`} checked={choice === `option:${index}`}
          onChange={() => setChoice(`option:${index}`)} />
        <span className="pc-question-answer-title">{checkModeQuestion ? index === 0 ? 'Code' : 'Code and Browser' : option}{index === 0 && <> <small>(Recommended)</small></>}</span>
      </label>)}
      {!checkModeQuestion && <div className="pc-question-answer-choice pc-question-custom-choice">
        <input id={`${id}-others`} type="radio" name={`${id}-answer`} value="custom" checked={customSelected} onChange={() => setChoice('custom')} />
        <label className="pc-question-answer-title" htmlFor={`${id}-others`}>Other option</label>
        {customSelected && <input type="text" className="pc-question-custom-input" aria-label="Your preference" autoFocus maxLength={2000}
          value={custom} onChange={event => setCustom(event.target.value)} placeholder="Say Anything" />}
      </div>}
    </fieldset>
    <div className="pc-question-actions">
      {secondsRemaining !== undefined && <p className="pc-question-countdown" role="status">Automatic answer in <span>{secondsRemaining}</span> seconds</p>}
      <button type="submit" className="ck-button is-small is-primary" disabled={saving || !canSend}>
        {saving ? 'Sending…' : 'Send'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}
