import { beforeEach } from 'vitest';
import { resetVerificationCaches } from '../../src/auth/verificationCache.js';

// Tests reuse fixed user and project IDs with different mocked answers; remembered sign-in and membership
// results from one test must not answer the next.
beforeEach(() => resetVerificationCaches());
