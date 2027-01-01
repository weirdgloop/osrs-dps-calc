import { describe, expect, test } from '@jest/globals';
import { getTestMonsterById } from '@/tests/utils/TestUtils';
import applyTobScaling from '@/lib/scaling/TheatreOfBlood';

describe('Nylocas Prinkipas (melee) hp scales with party size', () => {
  test.each([
    [3, 300],
    [5, 400],
  ])('size=%d', (partySize, hp) => {
    const m = getTestMonsterById(10803, { inputs: { partySize } });
    expect(applyTobScaling(m).skills.hp).toBe(hp);
  });
});
