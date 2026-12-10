import type { ConversationRequest } from './types.js';

const reviewVerb = '(?:conduct|start|run|perform|proceed(?:\\s+with)?)';
const namedReview = new RegExp(`^(?:(?:please|can you|could you|would you)\\s+)*(?:${reviewVerb}\\s+(?:(?:a|the)\\s+)?(?:(?:code|static)\\s+)?review\\s+(?:on|of|for)\\s+|review\\s+)(?:the\\s+)?[\x60"']?([\\w./-]+)[\x60"']?(?:\\s+module)?[.!]?$`, 'i');

export function namedReviewScope(text: string) {
  const request = text.trim()
    .replace(/^(?:I (?:want|would like) to|I'd like to)\s+/i, '')
    .replace(/\s+in\s+code\s+and\s+browser(?=[.!?]?$)/i, '')
    .replace(/\s+feature(?=[.!?]?$)/i, '');
  const match = namedReview.exec(request);
  return match?.[1].toLowerCase().replace(/^\.\//, '').replace(/\/$/, '');
}

export function namedReviewCheckMode(text: string, mode: ConversationRequest['input']['mode'], permission: ConversationRequest['input']['permission']) {
  if (requestsExplicitCodeCheck(text) || requestsCodeReviewWithoutBrowser(text)) return 'code';
  if (!namedReviewScope(text)) return undefined;
  if (/\bin\s+code\s+and\s+browser[.!?]?$/i.test(text.trim())) return 'both';
  if (/\b(?:code|static) review\b/i.test(text)) return 'code';
  if (mode === 'browser' && permission === 'ask') return undefined;
  return mode === 'both' ? 'both' : 'code';
}

export function requestsExplicitCodeCheck(text: string) {
  const request = text.trim();
  return !/\bin\s+code\s+and\s+browser[.!?]?$/i.test(request)
    && /^(?:(?:please|can you|could you|would you)\s+)*(?:run|start|conduct|perform|rerun|re-run)\s+(?:(?:a|the|this)\s+)?(?:code|static)\s+(?:check|review|verification)(?=\s|[.!?]|$)/i.test(request);
}

export function requestsCodeReviewWithoutBrowser(text: string) {
  return /\b(?:conduct|do|perform|run|start)\s+(?:a\s+)?(?:(?:code|static)\s+)?review\b/i.test(text)
    && /\b(?:(?:no need(?: for)?|skip)\s+(?:a\s+|the\s+)?browser(?:\s+(?:check|test|verification))?|code(?:\s+review)?\s+only)[.!]?$/i.test(text.trim());
}

export function isCheckModeQuestion(question: string, options: readonly string[]) {
  return /^Which Check mode should I use[?]$/i.test(question.trim())
    && options.length === 2 && /^code$/i.test(options[0].trim()) && /^code and browser$/i.test(options[1].trim());
}

export function asksForProjectStatus(text: string) {
  return /^(?:where (?:are )?we(?: at)?(?: now)?|(?:(?:what(?:'s| is) (?:the |our )?|show me the )?(?:current |project )?)status(?: now)?)[?.!\s]*$/i.test(text.trim());
}

export function asksForSavedCheckScope(text: string) {
  const question = text.trim().replace(/^(?:explain|tell me|show me)\s+/i, '');
  const subject = String.raw`(?:(?:this|that|the|the last|the latest|the previous)\s+(?:saved\s+)?check|it)`;
  const coverageQuestion = new RegExp(String.raw`^(?:what(?: scope)?|which (?:files|sources))\s+(?:(?:did|does|do)\s+)?${subject}\s+cover(?:ed)?[?.!]*$`, 'i');
  return coverageQuestion.test(question)
    || /^(?:what(?:'s| is| was) the |show (?:me )?the )?(?:saved )?check scope[?.!]*$/i.test(question);
}

export function namesLatestSavedCheck(text: string) {
  return /\bthe (?:last|latest)\s+(?:saved\s+)?check\b/i.test(text);
}

export function asksWhichSavedCheck(text: string) {
  return /^which\s+(?:saved\s+)?(?:["“][^"”\r\n]+["”]\s+)?check\s+do you mean\s*\?/i.test(text.trim());
}

export function asksForProjectCoverage(text: string) {
  const question = text.trim().replace(/^please\s+/i, '');
  return /^(?:(?:what|which)\b|(?:show|list|tell me)\b)/i.test(question)
    && /\b(?:unchecked|coverage|(?:haven['’]?t|hasn['’]?t|weren['’]?t|not|never)\s+(?:(?:been|we|i|you)\s+){0,2}(?:check\w*|test\w*|cover\w*|verif\w*))\b/i.test(question);
}

export function fullCheckFocus(text: string) {
  const match = /^(?:(?:please|can you|could you|would you)\s+)*(?:run|start|conduct)\s+(?:(?:a|the)\s+full\s+check|both(?:\s+checks)?|code\s+(?:and|\+)\s+browser(?:\s+checks?)?)(?:\s+(?:for|focused on)\s+([^\r\n]+?))?[.!?]?$/i.exec(text.trim());
  return match ? (match[1]?.trim() ?? '') : undefined;
}

export function requestsFullCheck(text: string) {
  return fullCheckFocus(text) !== undefined;
}

export function conversationApproval(text: string): 'any' | 'code' | null {
  const match = /^(?:please\s+)?(?:proceed|go ahead)(?:\s+(?:with|in)\s+(code)(?:\s+review)?(?:\s+only)?(?:\s+first)?)?[.!]?$/i.exec(text.trim());
  return match ? (match[1] ? 'code' : 'any') : null;
}
export function conversationQuestionOptions(request: Pick<ConversationRequest, 'action' | 'reply' | 'questionOptions' | 'reviewContinuation' | 'questions' | 'pendingQuestionId'>) {
  const pending = request.pendingQuestionId && request.questions?.find(question => question.id === request.pendingQuestionId && !question.answer);
  if (pending) return pending.options;
  if (request.questions?.at(-1)?.skippedAt) return [];
  if (request.reviewContinuation) return request.questionOptions ?? [];
  if (!request.reply) return [];
  if (request.action === 'clarify' && request.questionOptions?.length) return request.questionOptions;
  if (request.action !== 'clarify' && request.action !== 'explain') return [];
  const pair = /^Which\s+[^\n*]{1,400}:\s+\*\*([^\n*]{1,100})\*\*,?\s+or\s+\*\*([^\n*]{1,100})\*\*(?:\s+verification)?\?$/i.exec(request.reply.trim());
  return pair && pair[1] !== pair[2] ? [pair[1], pair[2]] : [];
}

export function isCodeReviewChoice(question: string | undefined, option: string | undefined) {
  return Boolean(question && option && /\b(?:verification|review|check mode)\b/i.test(question)
    && /^(?:run\s+)?(?:code(?:\s+review)?\s+only|code\s+review|code)$/i.test(option.trim()));
}
