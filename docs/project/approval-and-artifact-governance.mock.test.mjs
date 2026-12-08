// Specification proof of concept. These in-memory adapters do not run Centinel.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const requestedParts = {
  code: ['code'],
  browser: ['browser'],
  both: ['code', 'browser'],
};

function createApprovalStore() {
  const records = new Map();
  const key = (result) => result.id + '/' + result.revision;

  return {
    open(result) {
      if (!result.approvalRequired) return undefined;

      const parts = requestedParts[result.mode].map((part) => result.parts[part]);
      if (parts.some((part) => !part?.settled) || !parts.some((part) => part.reportable)) {
        return undefined;
      }

      if (!records.has(key(result))) {
        records.set(key(result), { state: 'pending', mode: result.mode, parts: structuredClone(result.parts) });
      }
      return structuredClone(records.get(key(result)));
    },
    decide(result, { revision, actor, origin, choice, reason }) {
      if (origin !== 'explicit-result-action') throw new Error('Explicit result action required');
      if (actor !== result.owner) throw new Error('Owner required');
      if (revision !== result.revision) throw new Error('Stale result revision');

      const approval = records.get(key(result));
      if (approval?.state !== 'pending') throw new Error('No pending decision');
      if (!['accepted', 'rejected'].includes(choice)) throw new Error('Unsupported decision');
      if (choice === 'rejected' && !reason?.trim()) throw new Error('Rejection reason required');

      approval.state = choice;
      approval.actor = actor;
      approval.reason = reason;
      return structuredClone(approval);
    },
  };
}

function savedResult(mode, overrides = {}) {
  return {
    id: 'check-1',
    revision: 1,
    mode,
    owner: 'project-owner',
    permission: 'auto',
    approvalRequired: true,
    parts: Object.fromEntries(requestedParts[mode].map((kind) =>
      [kind, { settled: true, reportable: true, outcome: 'completed' }])),
    ...overrides,
  };
}

describe('Human Approval Gateway mock', () => {
  for (const mode of Object.keys(requestedParts)) {
    test(mode + ' in Auto stays pending until the owner submits an explicit decision', () => {
      const approvals = createApprovalStore();
      const result = savedResult(mode);
      assert.equal(approvals.open(result).state, 'pending');

      const answer = { revision: 1, actor: result.owner, choice: 'accepted' };
      assert.throws(() => approvals.decide(result, { ...answer, origin: 'countdown' }), /Explicit/);
      assert.throws(() => approvals.decide(result, { ...answer, origin: 'conversation-reply' }), /Explicit/);
      assert.throws(() => approvals.decide(result, {
        ...answer, actor: 'project-viewer', origin: 'explicit-result-action',
      }), /Owner/);
      assert.equal(approvals.open(result).state, 'pending');

      const decided = approvals.decide(result, { ...answer, origin: 'explicit-result-action' });
      assert.equal(decided.state, 'accepted');
      assert.equal(decided.actor, result.owner);
      assert.deepEqual(approvals.open(result), decided);
    });
  }

  test('Both waits for Browser to settle, then retains its failure alongside the decision', () => {
    const approvals = createApprovalStore();
    const result = savedResult('both');
    result.parts.browser = { settled: false, reportable: false, outcome: 'running' };
    assert.equal(approvals.open(result), undefined);

    result.parts.browser = { settled: true, reportable: false, outcome: 'startup_failed' };
    assert.equal(approvals.open(result).state, 'pending');

    const submission = { revision: 1, actor: result.owner, origin: 'explicit-result-action', choice: 'rejected' };
    assert.throws(() => approvals.decide(result, submission), /reason/);
    const decided = approvals.decide(result, { ...submission, reason: 'Browser evidence is required' });
    assert.equal(decided.state, 'rejected');
    assert.equal(decided.parts.browser.outcome, 'startup_failed');
    assert.equal(result.parts.code.outcome, 'completed');

    const rerun = { ...result, revision: 2 };
    assert.equal(approvals.open(rerun).state, 'pending');
    assert.throws(() => approvals.decide(rerun, submission), /Stale/);
  });

  test('approval opt-out produces no question in any Check mode', () => {
    const approvals = createApprovalStore();
    for (const mode of Object.keys(requestedParts)) {
      assert.equal(approvals.open(savedResult(mode, { approvalRequired: false })), undefined);
    }
  });
});

const standard = 'Exported TypeScript functions must declare a return type.';
const design = 'Reject quantities outside the integer range 1 through 10 before saving an order.';
const vagueDesign = 'Handle invalid quantities appropriately.';
const categories = ['standards', 'design'];

function assessGovernance({ documents, inventoryComplete = true, code, classification, comparisons }) {
  return Object.fromEntries(categories.map((category) => {
    const citation = classification[category];
    const source = citation && documents.find((document) =>
      document.version === citation.version
      && document.text?.includes(citation.excerpt)
      && citation.excerpt.trim().length > 0);

    if (!source) {
      const uncertain = citation || !inventoryComplete || documents.some((document) => document.text == null);
      return [category, { presence: uncertain ? 'could_not_verify' : 'missing', comparisons: [] }];
    }

    const assessed = comparisons.filter((comparison) => comparison.category === category).map((comparison) => {
      const alignedDocument = comparison.documentVersion === source.version
        && comparison.documentExcerpt === citation.excerpt;
      const alignedCode = comparison.codeVersion === code.version
        && Boolean(comparison.codeExcerpt?.trim())
        && code.text.includes(comparison.codeExcerpt);

      return {
        item: comparison.item,
        verdict: citation.clear && alignedDocument && alignedCode ? comparison.verdict : 'unchecked',
      };
    });
    return [category, { presence: 'provided', quality: citation.clear ? 'clear' : 'unclear', comparisons: assessed }];
  }));
}

const originalCode = {
  version: 'original',
  text: 'export function saveOrder(quantity: number) { return persist(quantity); }',
};
const correctedCode = {
  version: 'corrected',
  text: 'export function saveOrder(quantity: number): Order { if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error(); return persist(quantity); }',
};

function fixture(code, verdict) {
  return {
    documents: [{ name: 'project-notes.md', version: 'notes-v1', text: standard + '\n' + design }],
    code,
    classification: {
      standards: { version: 'notes-v1', excerpt: standard, clear: true },
      design: { version: 'notes-v1', excerpt: design, clear: true },
    },
    comparisons: categories.map((category) => ({
      category,
      item: category === 'design' ? 'D-01' : 'STD-01',
      documentVersion: 'notes-v1',
      documentExcerpt: category === 'design' ? design : standard,
      codeVersion: code.version,
      codeExcerpt: code.text,
      verdict,
    })),
  };
}

describe('Artifact Governance mock', () => {
  test('a misleading filename does not establish presence, and unreadable scope stays uncertain', () => {
    const input = { code: originalCode, classification: {}, comparisons: [] };
    const missing = assessGovernance({
      ...input,
      documents: [{ name: 'coding-standards.md', version: 'v1', text: 'Meeting agenda' }],
    });
    for (const category of categories) assert.equal(missing[category].presence, 'missing');

    const unknown = assessGovernance({
      ...input, documents: [{ name: 'design.pdf', version: 'v2', text: null }],
    });
    for (const category of categories) assert.equal(unknown[category].presence, 'could_not_verify');
  });

  test('one mixed document supports both categories and the mock verdicts are anchored to each code revision', () => {
    const baseline = assessGovernance(fixture(originalCode, 'deviates'));
    const fixed = assessGovernance(fixture(correctedCode, 'conforms'));

    for (const [category, item] of [['design', 'D-01'], ['standards', 'STD-01']]) {
      assert.equal(baseline[category].presence, 'provided');
      assert.deepEqual(baseline[category].comparisons, [{ item, verdict: 'deviates' }]);
      assert.deepEqual(fixed[category].comparisons, [{ item, verdict: 'conforms' }]);
    }
  });

  test('vague design, fabricated excerpts and stale code cannot yield verified conformance', () => {
    const sample = fixture(correctedCode, 'conforms');
    sample.documents[0].text = standard + '\n' + vagueDesign;
    sample.classification.design.excerpt = vagueDesign;
    sample.classification.design.clear = false;
    sample.comparisons.find((row) => row.category === 'design').documentExcerpt = vagueDesign;
    const standardComparison = sample.comparisons.find((row) => row.category === 'standards');

    standardComparison.codeExcerpt = 'fabricated guard';
    const withBadQuote = assessGovernance(sample);
    assert.equal(withBadQuote.design.quality, 'unclear');
    assert.equal(withBadQuote.design.comparisons[0].verdict, 'unchecked');
    assert.equal(withBadQuote.standards.comparisons[0].verdict, 'unchecked');

    standardComparison.codeExcerpt = correctedCode.text;
    standardComparison.codeVersion = originalCode.version;
    assert.equal(assessGovernance(sample).standards.comparisons[0].verdict, 'unchecked');
  });
});
