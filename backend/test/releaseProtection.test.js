import test from 'node:test';
import assert from 'node:assert/strict';
import { checkProtections } from '../scripts/verifyReleaseProtection.mjs';

test('release still contains every owner-approved protection', () => {
    const { count, problems } = checkProtections();
    assert.ok(count > 0);
    assert.deepEqual(problems, []);
});
