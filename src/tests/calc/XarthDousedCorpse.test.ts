import { describe, expect, test } from '@jest/globals';
import {
  calculatePlayerVsNpc, findEquipment, getTestMonsterById, getTestPlayer,
} from '@/tests/utils/TestUtils';
import BaseCalc from '@/lib/BaseCalc';
import { SECONDS_PER_TICK } from '@/lib/constants';
import { PlayerEquipment } from '@/types/Player';

const NORMAL_CORPSE_ID = 16687;
const DOUSED_CORPSE_ID = 16688;

const ELDER_MAUL = { weapon: findEquipment('Elder maul') };
const DRAGON_KNIFE = { weapon: findEquipment('Dragon knife', 'Unpoisoned') };
const WHIP = { weapon: findEquipment('Abyssal whip') };
const BOW = { weapon: findEquipment('Magic shortbow'), ammo: findEquipment('Rune arrow', 'Unpoisoned') };

const calculate = (monsterId: number, equipment: Partial<PlayerEquipment>) => {
  const m = getTestMonsterById(monsterId);
  const p = getTestPlayer(m, { equipment });
  const result = calculatePlayerVsNpc(m, p);
  return {
    ...result,
    style: p.style.type,
    maxHitDps: result.maxHit / (p.attackSpeed * SECONDS_PER_TICK),
  };
};

describe('Doused Xarth corpse', () => {
  test.each([
    { name: 'Elder maul', equipment: ELDER_MAUL, style: 'crush' },
    { name: 'Dragon knife', equipment: DRAGON_KNIFE, style: 'ranged' },
  ])('$name always max hits', ({ equipment, style }) => {
    const result = calculate(DOUSED_CORPSE_ID, equipment);
    expect(result.style).toBe(style);
    expect(result.maxHit).toBeGreaterThan(0);
    expect(result.accuracy).toBe(1);
    expect(result.dps).toBeCloseTo(result.maxHitDps, 10);
  });

  test.each([
    {
      name: 'Abyssal whip on doused corpse', id: DOUSED_CORPSE_ID, equipment: WHIP, style: 'slash',
    },
    {
      name: 'Magic shortbow on doused corpse', id: DOUSED_CORPSE_ID, equipment: BOW, style: 'ranged',
    },
    {
      name: 'Elder maul on normal corpse', id: NORMAL_CORPSE_ID, equipment: ELDER_MAUL, style: 'crush',
    },
  ])('$name rolls accuracy and damage as normal', ({ id, equipment, style }) => {
    const result = calculate(id, equipment);
    expect(result.style).toBe(style);
    expect(result.accuracy).toBeLessThan(1);
    expect(result.accuracy).toBeCloseTo(BaseCalc.getNormalAccuracyRoll(result.maxAttackRoll, result.npcDefRoll), 10);

    // uniform 0 to max, where an accurate 0 is raised to 1
    const averageHitFraction = 1 / 2 + 1 / (result.maxHit * (result.maxHit + 1));
    expect(result.dps).toBeCloseTo(result.maxHitDps * result.accuracy * averageHitFraction, 10);
  });
});
