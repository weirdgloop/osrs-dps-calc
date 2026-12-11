import { describe, expect, test } from '@jest/globals';
import {
  findEquipment, findSpell, getTestMonster, getTestPlayer,
} from '@/tests/utils/TestUtils';
import PlayerVsNPCCalc from '@/lib/PlayerVsNPCCalc';
import { AttackDistribution } from '@/lib/HitDist';

const allAccurate = (dist: AttackDistribution) => dist.dists.every((d) => d.hits.every((h) => h.hitsplats.every((s) => s.accurate)));
const hasInaccurate = (dist: AttackDistribution) => dist.dists.some((d) => d.hits.some((h) => h.hitsplats.some((s) => !s.accurate)));

describe('Soulflame horn (Entice)', () => {
  test('guarantees the next melee hit', () => {
    const m = getTestMonster();
    const base = {
      equipment: { weapon: findEquipment('Abyssal whip') },
      style: { type: 'slash', name: 'Flick', stance: 'Aggressive' },
      skills: { str: 99 },
    };
    const without = new PlayerVsNPCCalc(getTestPlayer(m, base), m);
    const withHorn = new PlayerVsNPCCalc(getTestPlayer(m, {
      ...base,
      buffs: { underSoulflameHorn: true },
    }), m);

    expect(hasInaccurate(without.getDistribution())).toBe(true);
    expect(allAccurate(withHorn.getDistribution())).toBe(true);
    expect(withHorn.getDps()).toBeGreaterThan(without.getDps());
  });

  test('only guarantees the first scythe hitsplat', () => {
    const m = getTestMonster('Kalphite Queen');
    const p = getTestPlayer(m, {
      equipment: { weapon: findEquipment('Scythe of Vitur') },
      style: { type: 'slash', name: 'Chop', stance: 'Aggressive' },
      skills: { str: 99 },
      buffs: { underSoulflameHorn: true },
    });
    const dist = new PlayerVsNPCCalc(p, m).getDistribution();

    expect(dist.dists).toHaveLength(3);
    expect(dist.dists[0].hits.every((h) => h.hitsplats.every((s) => s.accurate))).toBe(true);
    expect(dist.dists[1].hits.some((h) => h.hitsplats.some((s) => !s.accurate))).toBe(true);
    expect(dist.dists[2].hits.some((h) => h.hitsplats.some((s) => !s.accurate))).toBe(true);
  });

  test('dragon claws: the second accuracy check is guaranteed', () => {
    const m = getTestMonster();
    const base = {
      equipment: { weapon: findEquipment('Dragon claws') },
      style: { type: 'slash', name: 'Slice', stance: 'Aggressive' },
      skills: { str: 99 },
    };
    const without = new PlayerVsNPCCalc(getTestPlayer(m, base), m, { usingSpecialAttack: true });
    const withHorn = new PlayerVsNPCCalc(getTestPlayer(m, {
      ...base,
      buffs: { underSoulflameHorn: true },
    }), m, { usingSpecialAttack: true });

    const minAccurate = (calc: PlayerVsNPCCalc) => Math.min(
      ...calc.getDistribution().dists[0].hits.map((h) => h.hitsplats.filter((s) => s.accurate).length),
    );
    expect(minAccurate(without)).toBeLessThan(3);
    expect(minAccurate(withHorn)).toBeGreaterThanOrEqual(3);
    expect(withHorn.getDps()).toBeGreaterThan(without.getDps());
  });

  test('burning claws: no accuracy check can fail outright', () => {
    const m = getTestMonster();
    const p = getTestPlayer(m, {
      equipment: { weapon: findEquipment('Burning claws') },
      style: { type: 'slash', name: 'Slice', stance: 'Aggressive' },
      skills: { str: 99 },
      buffs: { underSoulflameHorn: true },
    });
    const dist = new PlayerVsNPCCalc(p, m, { usingSpecialAttack: true }).getDistribution();

    expect(allAccurate(dist)).toBe(true);
  });

  test('does not affect magic attacks', () => {
    const m = getTestMonster();
    const p = getTestPlayer(m, {
      equipment: { weapon: findEquipment('Trident of the Seas') },
      style: { type: 'magic', name: 'Autocast', stance: 'Autocast' },
      spell: findSpell('Water Strike'),
      skills: { magic: 99 },
      buffs: { underSoulflameHorn: true },
    });
    const dist = new PlayerVsNPCCalc(p, m).getDistribution();

    expect(hasInaccurate(dist)).toBe(true);
  });
});
