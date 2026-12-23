import { describe, expect, test } from '@jest/globals';
import { PartialDeep } from 'type-fest';
import {
  findEquipment, findEquipmentById, getTestMonster, getTestPlayer,
} from '@/tests/utils/TestUtils';
import Comparator, { CompareXAxis, CompareYAxis } from '@/lib/Comparator';
import NPCVsPlayerCalc from '@/lib/NPCVsPlayerCalc';
import PlayerVsNPCCalc from '@/lib/PlayerVsNPCCalc';
import { SECONDS_PER_TICK } from '@/lib/constants';
import { EquipmentCategory } from '@/enums/EquipmentCategory';
import { Prayer } from '@/enums/Prayer';
import { Monster } from '@/types/Monster';
import { Player, PlayerEquipment } from '@/types/Player';
import { getCombatStylesForCategory } from '@/utils';

const NECKLACE_OF_RUPTURE = 33639;
const SALVE_AMULET_EI = 12018;
const RUBY_DRAGON_BOLTS_E = 21944;
const DRAGON_BOLTS = 21905;

const equip = (ids: number[]): Partial<PlayerEquipment> => Object.fromEntries(
  ids.map((id) => findEquipmentById(id)).map((e) => [e.slot, e]),
);

const crossbowPlayer = (m: Monster, { neck = NECKLACE_OF_RUPTURE, ammo = RUBY_DRAGON_BOLTS_E, onSlayerTask = false } = {}): Player => getTestPlayer(m, {
  equipment: equip([27235, 27363, neck, ammo, 21012, 27238, 21000, 27241, 7462, 31097, 28310]),
  style: getCombatStylesForCategory(EquipmentCategory.CROSSBOW).find((s) => s.stance === 'Rapid')!,
  prayers: [Prayer.RIGOUR],
  boosts: { ranged: 13 },
  buffs: { onSlayerTask, kandarinDiary: true },
});

const halberdPlayer = (m: Monster): Player => getTestPlayer(m, {
  equipment: equip([24271, 13329, 29801, 22947, 29796, 11832, 11834, 22981, 31097, 28307]),
  style: getCombatStylesForCategory(EquipmentCategory.POLEARM).find((s) => s.name === 'Swipe')!,
  prayers: [Prayer.PIETY],
  boosts: { atk: 19, str: 19, def: 19 },
  buffs: { onSlayerTask: false, kandarinDiary: true },
});

// the test helpers don't start monsters at full hp by themselves
const fullHpMonster = (name: string, version: string, inputs: PartialDeep<Monster['inputs']> = {}): Monster => {
  const { hp } = getTestMonster(name, version).skills;
  return getTestMonster(name, version, { inputs: { monsterCurrentHp: hp, ...inputs } });
};

const duke = fullHpMonster('Duke Sucellus', 'Post-quest, Awake');
const drainedDuke = fullHpMonster('Duke Sucellus', 'Post-quest, Awake', { defenceReductions: { dwh: 1, bgs: 30 } });
const enragedAraxxor = fullHpMonster('Araxxor', '', { phase: 'Enraged' });
const vorkath = fullHpMonster('Vorkath', 'Post-quest');
const vardorvis = fullHpMonster('Vardorvis', 'Post-quest');
// raid scaling raises the max hp, and the calc then clamps the current hp to it
const baba = fullHpMonster('Ba-Ba', '', { toaInvocationLevel: 300, monsterCurrentHp: 9999 });

interface Scenario { name: string, m: Monster, p: Player }

const DUKE: Scenario = { name: 'ruby bolts', m: duke, p: crossbowPlayer(duke) };
const DRAINED_DUKE: Scenario = { name: 'ruby bolts, drained defence', m: drainedDuke, p: crossbowPlayer(drainedDuke) };
const ENRAGED_ARAXXOR: Scenario = { name: 'ruby bolts, enraged Araxxor', m: enragedAraxxor, p: crossbowPlayer(enragedAraxxor) };
const VORKATH: Scenario = { name: 'ruby bolts, over 500 hp', m: vorkath, p: crossbowPlayer(vorkath, { neck: SALVE_AMULET_EI, onSlayerTask: true }) };
const VARDORVIS: Scenario = { name: 'Vardorvis', m: vardorvis, p: halberdPlayer(vardorvis) };
const VARDORVIS_RUBY: Scenario = { name: 'Vardorvis with ruby bolts', m: vardorvis, p: crossbowPlayer(vardorvis) };
const KERIS: Scenario = { name: 'keris partisan of the sun in ToA', m: baba, p: getTestPlayer(baba, { equipment: { weapon: findEquipment('Keris partisan of the sun') } }) };
const NOT_HP_DEPENDENT: Scenario = { name: 'not hp dependent', m: duke, p: crossbowPlayer(duke, { ammo: DRAGON_BOLTS }) };

const ALL_SCENARIOS = [DUKE, DRAINED_DUKE, ENRAGED_ARAXXOR, VORKATH, VARDORVIS, VARDORVIS_RUBY, KERIS, NOT_HP_DEPENDENT];

describe('average ttk', () => {
  test.each([
    { name: 'Duke Sucellus', scenario: DUKE, expected: 193.1 },
    { name: 'Enraged Araxxor', scenario: ENRAGED_ARAXXOR, expected: 202.8 },
    { name: 'Vorkath', scenario: VORKATH, expected: 71.3 },
    { name: 'Vardorvis', scenario: VARDORVIS, expected: 100.8 },
  ])('$name', ({ scenario: { m, p }, expected }) => {
    const ttk = new PlayerVsNPCCalc(p, m).getTtk();
    expect(Math.abs(ttk - expected)).toBeLessThan(0.3);
  });

  test('is unchanged when the dist does not depend on hp', () => {
    const { m, p } = NOT_HP_DEPENDENT;
    // value from before hp-dependent dists were supported
    expect(new PlayerVsNPCCalc(p, m).getTtk()).toBeCloseTo(284.9747864477023, 9);
  });

  test.each(ALL_SCENARIOS)('agrees with the ttk chart: $name', ({ m, p }) => {
    const calc = new PlayerVsNPCCalc(p, m);

    let probability = 0;
    let ticks = 0;
    calc.getTtkDistribution().forEach((prob, tick) => {
      probability += prob;
      ticks += prob * tick;
    });

    // the chart lands its first hit on tick 1, instead of after a full attack
    const expected = calc.getTtk() / SECONDS_PER_TICK - (calc.getAttackSpeed() - 1);
    expect(Math.abs(ticks / probability - expected)).toBeLessThan(0.1);
  });
});

describe('dist at a lower hp matches a new calc at that hp', () => {
  test.each(ALL_SCENARIOS)('$name', ({ m, p }) => {
    const calc = new PlayerVsNPCCalc(p, m);
    const baseDist = calc.getDistribution().singleHitsplat.withProbabilisticDelays(calc.getWeaponDelayProvider());

    for (let hp = 1; hp < m.skills.hp; hp++) {
      const actual = calc.distAtHp(baseDist, hp).reduce((acc, [wh]) => acc + wh.getExpectedValue(), 0);
      const expected = new PlayerVsNPCCalc(p, { ...m, inputs: { ...m.inputs, monsterCurrentHp: hp } }).getDistribution().getExpectedDamage();
      if (Math.abs(actual - expected) > 1e-9) {
        throw new Error(`hp=${hp} expected=${expected} actual=${actual}`);
      }
    }
  });
});

describe('callers that pass an already scaled monster', () => {
  const compareTtk = (m: Monster, p: Player, xAxis: CompareXAxis): number[] => {
    const [entries] = new Comparator([p], m, xAxis, CompareYAxis.PLAYER_TTK).getEntries();
    return entries.map((e) => parseFloat(e[p.name] as string));
  };

  test.each([ENRAGED_ARAXXOR, VARDORVIS])('comparator and damage taken use the same ttk: $name', ({ m, p }) => {
    const ttk = new PlayerVsNPCCalc(p, m).getTtk();
    expect(compareTtk(m, p, CompareXAxis.STAT_DECAY_RESTORE)[0]).toBeCloseTo(ttk, 2);
    expect(new NPCVsPlayerCalc(p, m).getPlayerVsNPCCalc().getTtk()).toBeCloseTo(ttk, 9);
  });

  test('comparator defence axis still affects Vardorvis', () => {
    const { m, p } = VARDORVIS;
    const ttks = compareTtk(m, p, CompareXAxis.MONSTER_DEF);
    expect(ttks[100]).toBeLessThan(ttks[0] - 5);
    expect(ttks[ttks.length - 1]).toBeLessThan(ttks[100] - 5);
  });
});
