import { describe, expect, test } from '@jest/globals';
import { scalePartySumMiningLevel } from '@/app/components/monster/settings/PartySizeSetting';

describe('scalePartySumMiningLevel', () => {
  test('defaults scale to party size times 99', () => {
    expect(scalePartySumMiningLevel(99, 1, 4)).toBe(396);
    expect(scalePartySumMiningLevel(99, 1, 7)).toBe(693);
  });

  test('preserves a customised average mining level', () => {
    expect(scalePartySumMiningLevel(85, 1, 4)).toBe(340);
    expect(scalePartySumMiningLevel(297, 3, 6)).toBe(594);
  });

  test('shrinks with the party', () => {
    expect(scalePartySumMiningLevel(396, 4, 1)).toBe(99);
  });

  test('clamps to the mining sum range', () => {
    expect(scalePartySumMiningLevel(9900, 1, 100)).toBe(9900);
    expect(scalePartySumMiningLevel(1, 100, 1)).toBe(1);
  });

  test('ignores invalid party sizes', () => {
    expect(scalePartySumMiningLevel(99, 0, 4)).toBe(99);
    expect(scalePartySumMiningLevel(99, 1, 0)).toBe(99);
  });
});
