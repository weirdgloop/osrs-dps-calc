import { describe, expect, test } from '@jest/globals';
import { findEquipment, getTestMonster, getTestPlayer } from '@/tests/utils/TestUtils';
import PlayerVsNPCCalc from '@/lib/PlayerVsNPCCalc';

const m = getTestMonster();

function bludgeonPlayer(prayerBoost: number) {
  return getTestPlayer(m, {
    equipment: {
      weapon: findEquipment('Abyssal bludgeon'),
    },
    style: {
      type: 'crush',
      name: 'Pound',
      stance: 'Aggressive',
    },
    skills: {
      str: 99,
    },
    boosts: {
      prayer: prayerBoost,
    },
  });
}

describe('Abyssal bludgeon', () => {
  test('special attack scales with drained prayer points', () => {
    const full = new PlayerVsNPCCalc(bludgeonPlayer(0), m, { usingSpecialAttack: true });
    const drained = new PlayerVsNPCCalc(bludgeonPlayer(-50), m, { usingSpecialAttack: true });

    expect(drained.getMax()).toBeGreaterThan(full.getMax());
  });

  test('drained prayer does not affect the normal max hit', () => {
    const full = new PlayerVsNPCCalc(bludgeonPlayer(0), m);
    const drained = new PlayerVsNPCCalc(bludgeonPlayer(-50), m);

    expect(drained.getMax()).toBe(full.getMax());
  });
});
