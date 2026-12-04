import { describe, expect, test } from '@jest/globals';
import { findEquipment, getTestMonster, getTestPlayer } from '@/tests/utils/TestUtils';
import PlayerVsNPCCalc from '@/lib/PlayerVsNPCCalc';
import { Prayer } from '@/enums/Prayer';

const m = getTestMonster();

describe('Eye of Ayak', () => {
  test('applies the special attack multiplier after the magic damage bonus', () => {
    const p = getTestPlayer(m, {
      equipment: {
        weapon: findEquipment('Eye of Ayak', 'Charged'),
        neck: findEquipment('Occult necklace'),
      },
      style: {
        type: 'magic',
        name: 'Autocast',
        stance: 'Autocast',
      },
      prayers: [Prayer.AUGURY],
      skills: {
        magic: 99,
      },
    });

    // Base max hit: floor(99 / 3) - 6 = 27
    // With Occult necklace (5%) and Augury (4%): floor(27 * 1.09) = 29
    // Special attack: floor(29 * 1.3) = 37, not floor(27 * 1.3) + 9% = 38
    const calc = new PlayerVsNPCCalc(p, m, { usingSpecialAttack: true });
    expect(calc.getMax()).toBe(37);
  });
});
