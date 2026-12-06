import { describe, it, expect } from 'vitest';
import { calculateRisk, scoreFindings } from '../src/riskScore';

describe('calculateRisk', () => {
  it('returns critical level for high-severity security finding', () => {
    const result = calculateRisk({
      severity: 'critical',
      confidence: 'high',
      category: 'security_concern',
      filePath: 'src/auth/login.ts',
    });
    expect(result.risk.level).toBe('critical');
    expect(result.risk.score).toBeGreaterThanOrEqual(0.8);
  });

  it('returns info level for low-severity, low-confidence finding', () => {
    const result = calculateRisk({
      severity: 'info',
      confidence: 'low',
      category: 'style',
      filePath: 'src/utils/format.ts',
    });
    expect(result.risk.level).toBe('info');
    expect(result.risk.score).toBeLessThanOrEqual(0.2);
  });

  it('applies security boost for security categories', () => {
    const secure = calculateRisk({
      severity: 'medium',
      confidence: 'medium',
      category: 'sec-sql-injection',
      filePath: 'src/db/query.ts',
    });
    const nonSecure = calculateRisk({
      severity: 'medium',
      confidence: 'medium',
      category: 'style',
      filePath: 'src/db/query.ts',
    });
    expect(secure.risk.factors.securityBoost).toBe(1.0);
    expect(secure.risk.score).toBeGreaterThan(nonSecure.risk.score);
  });

  it('applies security boost for high-risk paths', () => {
    const result = calculateRisk({
      severity: 'low',
      confidence: 'low',
      category: 'style',
      filePath: 'src/api/users.ts',
    });
    expect(result.risk.factors.securityBoost).toBe(0.7);
  });

  it('uses default weights for unknown severity/confidence', () => {
    const result = calculateRisk({
      severity: 'unknown',
      confidence: 'unknown',
      category: 'style',
      filePath: 'src/app.ts',
    });
    expect(result.risk.factors.severity).toBe(0.5);
    expect(result.risk.factors.confidence).toBe(0.5);
  });

  it('calculates module importance from dependency ratio', () => {
    const highDep = calculateRisk({
      severity: 'low',
      confidence: 'low',
      category: 'style',
      filePath: 'src/utils.ts',
      dependencies: 10,
      totalFiles: 20,
    });
    const lowDep = calculateRisk({
      severity: 'low',
      confidence: 'low',
      category: 'style',
      filePath: 'src/utils.ts',
      dependencies: 0,
      totalFiles: 20,
    });
    expect(highDep.risk.factors.moduleImportance).toBeGreaterThan(lowDep.risk.factors.moduleImportance);
  });

  it('clamps module importance to [0.3, 1.0]', () => {
    const zero = calculateRisk({
      severity: 'low',
      confidence: 'low',
      category: 'style',
      filePath: 'src/a.ts',
      dependencies: 0,
      totalFiles: 0,
    });
    expect(zero.risk.factors.moduleImportance).toBe(0.5); // totalFiles=0 fallback

    const max = calculateRisk({
      severity: 'low',
      confidence: 'low',
      category: 'style',
      filePath: 'src/a.ts',
      dependencies: 100,
      totalFiles: 10,
    });
    expect(max.risk.factors.moduleImportance).toBe(1.0);
  });
});

describe('scoreFindings', () => {
  it('scores a batch of findings', () => {
    const findings = [
      { severity: 'critical', confidence: 'high', category: 'security_concern', filePath: 'src/auth.ts' },
      { severity: 'low', confidence: 'low', category: 'style', filePath: 'src/util.ts' },
    ];
    const results = scoreFindings(findings, 50);
    expect(results).toHaveLength(2);
    expect(results[0].risk.score).toBeGreaterThan(results[1].risk.score);
  });

  it('passes dependency counts to calculateRisk', () => {
    const findings = [
      { severity: 'medium', confidence: 'medium', category: 'style', filePath: 'src/a.ts' },
    ];
    const results = scoreFindings(findings, 10, { 'src/a.ts': 5 });
    expect(results[0].risk.factors.moduleImportance).toBeGreaterThan(0.3);
  });
});
