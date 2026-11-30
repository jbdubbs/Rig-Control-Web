// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isNewerVersion as serverCompare } from '../../server/updateCheck.ts';
import { isNewerVersion as clientCompare } from '../../src/utils/version.ts';

// src/utils/version.ts is a deliberate copy of the server comparison (#139); keep them identical.
describe('release version comparison: server and client copies agree', () => {
  const versions = ['1.5.2', 'v1.5.2', '1.5.3', '1.5.3-test-129', '1.10.0', '2.0.0', '06.15.2026-BetaFinal', 'unknown', '', '1.5', '1.5.2.1'];
  it('gives the same answer for every pair', () => {
    for (const a of versions) {
      for (const b of versions) {
        expect(clientCompare(a, b), `${a} vs ${b}`).toBe(serverCompare(a, b));
      }
    }
  });
});
