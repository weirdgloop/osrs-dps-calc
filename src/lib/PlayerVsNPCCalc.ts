import { Player } from '@/types/Player';
import { Monster } from '@/types/Monster';
import {
  AttackDistribution,
  cappedRerollTransformer,
  DEFAULT_TRANSFORM_OPTS,
  DelayedHit,
  divisionTransformer,
  flatAddTransformer,
  flatLimitTransformer,
  HitDistribution,
  Hitsplat,
  HitTransformer, linearMaxTransformer,
  linearMinTransformer,
  multiplyTransformer,
  TransformOpts,
  WeaponDelayProvider,
  WeightedHit,
} from '@/lib/HitDist';
import {
  canUseSunfireRunes,
  isBindSpell,
} from '@/types/Spell';
import { PrayerData, PrayerMap } from '@/enums/Prayer';
import { isVampyre, MonsterAttribute } from '@/enums/MonsterAttribute';
import {
  ABYSSAL_SIRE_TRANSITION_IDS,
  ALWAYS_MAX_HIT_MONSTERS,
  BA_ATTACKER_MONSTERS,
  BORK_IDS,
  DOOM_OF_MOKHAIOTL_IDS,
  ECLIPSE_MOON_IDS,
  FREEZE_THRESHOLD_NPCS,
  GLOWING_CRYSTAL_IDS,
  GUARANTEED_ACCURACY_MONSTERS,
  GUARDIAN_IDS,
  HUEYCOATL_PHASE_IDS,
  HUEYCOATL_TAIL_IDS,
  ICE_DEMON_IDS,
  IMMUNE_TO_MAGIC_DAMAGE_NPC_IDS,
  IMMUNE_TO_MELEE_DAMAGE_NPC_IDS,
  IMMUNE_TO_NON_SALAMANDER_MELEE_DAMAGE_NPC_IDS,
  IMMUNE_TO_RANGED_DAMAGE_NPC_IDS,
  KEPHRI_OVERLORD_IDS,
  MAD_ANGEL_IDS,
  MAGGOT_KING_ID,
  NIGHTMARE_TOTEM_IDS,
  OCELLUS_P3_IDS,
  OLM_HEAD_IDS,
  OLM_MAGE_HAND_IDS,
  OLM_MELEE_HAND_IDS,
  ONE_HIT_MONSTERS,
  P2_WARDEN_IDS,
  SECONDS_PER_TICK,
  TANGLEFOOT_IDS,
  TEKTON_IDS,
  TITAN_BOSS_IDS,
  TITAN_ELEMENTAL_IDS,
  TOMBS_OF_AMASCUT_MONSTER_IDS,
  TTK_DIST_EPSILON,
  TTK_DIST_MAX_ITER_ROUNDS,
  UNDERWATER_MONSTERS,
  USES_DEFENCE_LEVEL_FOR_MAGIC_DEFENCE_NPC_IDS,
  VERZIK_P1_IDS,
  VESPULA_IDS,
  YAMA_VOID_FLARE_IDS,
  ZULRAH_IDS,
} from '@/lib/constants';
import { EquipmentCategory } from '@/enums/EquipmentCategory';
import { DetailKey } from '@/lib/CalcDetails';
import {
  binomal, Factor, iLerp, MinMax,
} from '@/lib/Math';
import {
  AmmoApplicability,
  ammoApplicability,
  calculateAttackSpeed,
  getHighestOffensiveStyle,
  WEAPON_SPEC_COSTS,
} from '@/lib/Equipment';
import BaseCalc, { CalcOpts, InternalOpts } from '@/lib/BaseCalc';
import { scaleMonster, scaleMonsterHpOnly } from '@/lib/MonsterScaling';
import { CombatStyleType, getRangedDamageType } from '@/types/PlayerCombatStyle';
import { range, some, sum } from 'd3-array';
import { FeatureStatus } from '@/utils';
import UserIssueType from '@/enums/UserIssueType';
import {
  BoltContext,
  diamondBolts,
  dragonstoneBolts,
  onyxBolts,
  opalBolts,
  pearlBolts,
  rubyBoltDamage,
  rubyBolts,
} from '@/lib/dists/bolts';
import { burningClawDoT, burningClawSpec, dClawDist } from '@/lib/dists/claws';
import getSpellMaxHit from '@/types/SpellMax';

const PARTIALLY_IMPLEMENTED_SPECS: string[] = [
  'Ancient godsword',
  "Zorya's tome", // missing the follow-up attack buffs
];

// https://oldschool.runescape.wiki/w/Category:Weapons_with_Special_attacks
// Some entries are intentionally omitted as they are not dps-related (e.g. dragon skilling tools, ivandis flail, dbaxe)
const UNIMPLEMENTED_SPECS: string[] = [
  'Abyssal tentacle',
  'Ancient mace',
  'Armadyl crossbow',
  'Blue Moon spear',
  'Bone dagger',
  'Brine sabre',
  'Darklight',
  "Dinh's bulwark",
  'Dorgeshuun crossbow',
  'Dragon 2h sword',
  'Dragon crossbow',
  'Dragon hasta',
  'Dragon spear',
  'Dragon thrownaxe',
  'Eclipse atlatl',
  'Excalibur',
  'Granite maul',
  'Rune claws',
  'Staff of Balance',
  'Staff of Light',
  'Staff of the Dead',
  'Toxic Staff of the Dead',
  'Ursine chainmace',
  'Zamorakian hasta',
  'Zamorakian spear',
];

/**
 * Class for computing various player-vs-NPC metrics.
 */
export default class PlayerVsNPCCalc extends BaseCalc {
  private memoizedDist?: AttackDistribution;

  /**
   * Hit distributions already computed by {@link getDistributionAtHp}, so that hp values with
   * identical hit chances can share one. Only lives as long as this calc.
   */
  private distributionsAtLowerHp = new Map<string, AttackDistribution>();

  constructor(player: Player, monster: Monster, opts: Partial<CalcOpts> = {}) {
    super(player, monster, opts);

    if (!this.opts.noInit && this.isSpecSupported() === FeatureStatus.UNIMPLEMENTED) {
      this.addIssue(UserIssueType.EQUIPMENT_SPEC_UNSUPPORTED, 'This loadout\'s weapon special attack is not yet supported in the calculator.');
    }
  }

  /**
   * Get the NPC defence roll for this loadout, which is based on the player's current combat style
   */
  public getNPCDefenceRoll(): number {
    if (this.opts.overrides?.defenceRoll !== undefined) {
      return this.track(DetailKey.NPC_DEFENCE_ROLL_FINAL, this.opts.overrides.defenceRoll);
    }

    let defenceStyle: CombatStyleType = this.player.style.type;
    if (this.opts.usingSpecialAttack) {
      if (this.wearing([
        'Dragon claws',
        'Dragon dagger',
        'Dragon halberd',
        'Dragon longsword',
        'Dragon scimitar',
        'Crystal halberd',
        'Abyssal dagger',
        'Saradomin sword',
        'Arkan blade',
      ]) || this.isWearingGodsword()) {
        defenceStyle = 'slash';
      } else if (this.wearing(['Arclight', 'Emberlight', 'Dragon sword'])) {
        defenceStyle = 'stab';
      } else if (this.wearing(['Voidwaker', "Saradomin's blessed sword"])) {
        // doesn't really matter for voidwaker since it's 100% accuracy but eh
        defenceStyle = 'magic';
      } else if (this.wearing([
        'Dragon mace',
        'Crimson kisten',
      ])) {
        defenceStyle = 'crush';
      }
    }

    const level = this.track(
      DetailKey.NPC_DEFENCE_ROLL_LEVEL,
      defenceStyle === 'magic' && !USES_DEFENCE_LEVEL_FOR_MAGIC_DEFENCE_NPC_IDS.includes(this.monster.id)
        ? this.monster.skills.magic
        : this.monster.skills.def,
    );
    const effectiveLevel = this.trackAdd(DetailKey.NPC_DEFENCE_ROLL_EFFECTIVE_LEVEL, level, 9);

    let bonus: number;
    if (defenceStyle === 'ranged') {
      const rangedType = getRangedDamageType(this.player.equipment.weapon!.category);
      bonus = rangedType === 'mixed'
        ? Math.trunc((this.monster.defensive.light + this.monster.defensive.standard + this.monster.defensive.heavy) / 3)
        : this.monster.defensive[rangedType];
    } else {
      bonus = this.monster.defensive[defenceStyle || 'crush'];
    }

    const statBonus = this.trackAdd(DetailKey.NPC_DEFENCE_STAT_BONUS, defenceStyle ? bonus : 0, 64);
    let defenceRoll = this.trackFactor(DetailKey.NPC_DEFENCE_ROLL_BASE, effectiveLevel, [statBonus, 1]);

    const isCustomMonster = this.monster.id === -1;

    if (((TOMBS_OF_AMASCUT_MONSTER_IDS.includes(this.monster.id) && !KEPHRI_OVERLORD_IDS.includes(this.monster.id)) || isCustomMonster) && this.monster.inputs.toaInvocationLevel) {
      defenceRoll = this.trackFactor(DetailKey.NPC_DEFENCE_ROLL_TOA, defenceRoll, [250 + this.monster.inputs.toaInvocationLevel, 250]);
    }

    return this.track(DetailKey.NPC_DEFENCE_ROLL_FINAL, defenceRoll);
  }

  private getPlayerMaxMeleeAttackRoll(): number {
    const { style } = this.player;

    let effectiveLevel: number = this.trackAdd(DetailKey.DAMAGE_LEVEL, this.player.skills.atk, this.player.boosts.atk);

    for (const p of this.getCombatPrayers('factorAccuracy')) {
      effectiveLevel = this.trackFactor(DetailKey.PLAYER_ACCURACY_LEVEL_PRAYER, effectiveLevel, p.factorAccuracy!);
    }

    let stanceBonus = 8;
    if (style.stance === 'Accurate') {
      stanceBonus += 3;
    } else if (style.stance === 'Controlled') {
      stanceBonus += 1;
    }

    effectiveLevel = this.trackAdd(DetailKey.PLAYER_ACCURACY_EFFECTIVE_LEVEL, effectiveLevel, stanceBonus);

    const isWearingVoid = this.isWearingMeleeVoid();
    if (isWearingVoid) {
      effectiveLevel = this.trackFactor(DetailKey.PLAYER_ACCURACY_EFFECTIVE_LEVEL_VOID, effectiveLevel, [11, 10]);
    }

    const gearBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_GEAR_BONUS, style.type ? this.player.offensive[style.type] : 0, 64);
    const baseRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_ROLL_BASE, effectiveLevel, [gearBonus, 1]);
    let attackRoll = baseRoll;
    // Specific bonuses that are applied from equipment
    const mattrs = this.monster.attributes;
    const { buffs } = this.player;

    // These bonuses do not stack with each other
    if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      const factor = <Factor>[buffs.forinthrySurge ? 27 : 24, 20];
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_FORINTHRY_SURGE, attackRoll, factor);
    } else if (this.wearing(['Salve amulet (e)', 'Salve amulet(ei)']) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SALVE, attackRoll, [6, 5]);
    } else if (this.wearing(['Salve amulet', 'Salve amulet(i)']) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SALVE, attackRoll, [7, 6]);
    } else if (this.isWearingBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_BLACK_MASK, attackRoll, [7, 6]);
    }

    if (this.isWearingTzhaarWeapon() && this.isWearingObsidian()) {
      const obsidianBonus = this.trackFactor(DetailKey.PLAYER_ACCURACY_OBSIDIAN, baseRoll, [1, 10]);
      attackRoll = this.trackAdd(DetailKey.PLAYER_ACCURACY_OBSIDIAN, attackRoll, obsidianBonus);
    }

    if (this.isRevWeaponBuffApplicable()) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_REV_WEAPON, attackRoll, [3, 2]);
    }
    if (this.wearing(['Arclight', 'Emberlight']) && mattrs.includes(MonsterAttribute.DEMON)) {
      attackRoll = this.trackAddFactor(DetailKey.PLAYER_ACCURACY_DEMONBANE, attackRoll, this.demonbaneFactor(70));
    }
    if (this.wearing(['Silverlight', 'Darklight']) && mattrs.includes(MonsterAttribute.DEMON)) {
      attackRoll = this.trackAddFactor(DetailKey.PLAYER_ACCURACY_DEMONBANE, attackRoll, this.demonbaneFactor(60));
    }
    if (this.wearing(['Bone claws', 'Burning claws']) && mattrs.includes(MonsterAttribute.DEMON)) {
      attackRoll = this.trackAddFactor(DetailKey.PLAYER_ACCURACY_DEMONBANE, attackRoll, this.demonbaneFactor(5));
    }
    if (mattrs.includes(MonsterAttribute.DRAGON)) {
      if (this.wearing('Dragon hunter lance')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_DRAGONHUNTER, attackRoll, [6, 5]);
      } else if (this.wearing('Dragon hunter wand')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_DRAGONHUNTER, attackRoll, [7, 4]);
      }
    }
    if (this.wearing('Keris partisan of breaching') && mattrs.includes(MonsterAttribute.KALPHITE)) {
      // https://twitter.com/JagexAsh/status/1704107285381787952
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_KERIS, attackRoll, [133, 100]);
    }
    if (this.wearing('Keris partisan of the sun')
      && TOMBS_OF_AMASCUT_MONSTER_IDS.includes(this.monster.id)
      && this.monster.inputs.monsterCurrentHp < Math.trunc(this.monster.skills.hp / 4)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_KERIS, attackRoll, [5, 4]);
    }
    if (this.wearing(['Blisterwood flail', 'Blisterwood sickle']) && isVampyre(mattrs)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_VAMPYREBANE, attackRoll, [105, 100]);
    }
    if (this.wearing(['Hallowed flail', 'Sunspear']) && isVampyre(mattrs)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_VAMPYREBANE, attackRoll, [125, 100]);
    }
    if (this.isWearingSilverWeapon() && this.wearing("Efaritay's aid") && isVampyre(mattrs)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_EFARITAY, attackRoll, [23, 20]); // todo ordering? does this stack multiplicatively with vampyrebane?
    }

    if (this.wearing('Granite hammer') && mattrs.includes(MonsterAttribute.GOLEM)) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_GOLEMBANE, attackRoll, [13, 10]);
    }

    // Inquisitor's armour set gives bonuses when using the crush attack style
    if (style.type === 'crush') {
      let inqBonus = 0;
      if (this.wearing("Inquisitor's great helm")) {
        inqBonus += 1;
      }
      if (this.wearing("Inquisitor's hauberk")) {
        inqBonus += 2;
      }
      if (this.wearing("Inquisitor's plateskirt")) {
        inqBonus += 2;
      }
      if (inqBonus > 0) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_INQ, attackRoll, [200 + inqBonus, 200]);
      }
    }

    if (this.opts.usingSpecialAttack) {
      if (this.isWearingGodsword()) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [2, 1]);
      } else if (this.isWearingFang() || this.wearing('Arkan blade') || this.wearing('Granite hammer')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [3, 2]);
      } else if (this.wearing(['Elder maul', 'Dragon mace', 'Dragon sword', 'Dragon scimitar', 'Abyssal whip'])) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [5, 4]);
      } else if (this.wearing('Dragon dagger')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [23, 20]);
      } else if (this.wearing('Abyssal dagger')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [5, 4]);
      } else if (this.wearing('Soulreaper axe')) {
        const stacks = Math.max(0, Math.min(5, this.player.buffs.soulreaperStacks));
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [100 + 12 * stacks, 100]);
      } else if (this.wearing('Brine sabre')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [2, 1]);
      } else if (this.wearing('Barrelchest anchor')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [2, 1]);
      } else if (this.isSunspearFinisher()) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [7, 10]);
      } else if (this.isWearingBloodMoonSet()) {
        // https://discord.com/channels/324132423636090880/434286997360738305/1551904700293713971
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [5, 4]);
      }
    }

    return attackRoll;
  }

  /**
   * Get the player's max melee hit
   */
  private getPlayerMaxMeleeHit(): MinMax {
    const { style } = this.player;
    const { buffs } = this.player;

    const baseLevel: number = this.trackAdd(DetailKey.DAMAGE_LEVEL, this.player.skills.str, this.player.boosts.str);
    const gearBonus = this.trackAdd(DetailKey.DAMAGE_GEAR_BONUS, this.player.bonuses.str, 64);

    if (TANGLEFOOT_IDS.includes(this.monster.id) && this.wearing(['Magic secateurs', 'Magic secateurs (nz)'])) {
      // Farming level / 5 is added to strength bonus when using magic secateurs against tanglefooti
      const farmingLevel = this.player.skills.farming + this.player.boosts.farming;
      const farmingBonus = Math.trunc(farmingLevel / 5);
      const farmingGearBonus = this.track(
        DetailKey.DAMAGE_GEAR_BONUS_FARMING,
        gearBonus + farmingBonus,
        `${gearBonus} + (${farmingLevel} / 5) = ${gearBonus + farmingBonus}`,
      );

      // Prayers and stance bonus aren't included in calculating the max hit here
      const baseMax = this.trackMaxHitFromEffective(DetailKey.MAX_HIT_BASE, baseLevel, farmingGearBonus);

      // For some reason, 1 is subtracted at the end
      const maxHit = this.track(DetailKey.MAX_HIT_TANGLEFOOT, Math.max(0, baseMax - 1), `max(0, ${baseMax} - 1) = ${Math.max(0, baseMax - 1)}`);

      return [0, maxHit];
    }

    let effectiveLevel: number = baseLevel;

    for (const p of this.getCombatPrayers()) {
      if (p.name === 'Burst of Strength' && effectiveLevel <= 20) {
        effectiveLevel = this.trackAdd(DetailKey.DAMAGE_LEVEL_PRAYER, effectiveLevel, 1);
      } else {
        effectiveLevel = this.trackFactor(DetailKey.DAMAGE_LEVEL_PRAYER, effectiveLevel, p.factorStrength!);
      }
    }

    if (this.wearing('Soulreaper axe') && !this.opts.usingSpecialAttack) {
      // does not stack multiplicatively with prayers
      const stacks = Math.max(0, Math.min(5, buffs.soulreaperStacks));
      const bonus = this.trackFactor(DetailKey.DAMAGE_LEVEL_SOULREAPER_BONUS, baseLevel, [stacks * 6, 100]);
      effectiveLevel = this.trackAdd(DetailKey.DAMAGE_LEVEL_SOULREAPER, effectiveLevel, bonus);
    }

    let stanceBonus = 8;
    if (style.stance === 'Aggressive') {
      stanceBonus += 3;
    } else if (style.stance === 'Controlled') {
      stanceBonus += 1;
    }

    effectiveLevel = this.trackAdd(DetailKey.DAMAGE_EFFECTIVE_LEVEL, effectiveLevel, stanceBonus);

    const isWearingVoid = this.isWearingMeleeVoid();
    if (isWearingVoid) {
      effectiveLevel = this.trackFactor(DetailKey.DAMAGE_EFFECTIVE_LEVEL_VOID, effectiveLevel, [11, 10]);
    }

    const baseMax = this.trackMaxHitFromEffective(DetailKey.MAX_HIT_BASE, effectiveLevel, gearBonus);
    let [minHit, maxHit]: MinMax = [0, baseMax];

    if (this.wearing('Crystal blessing')) {
      const crystalPieces = (this.wearing('Crystal helm') ? 1 : 0) + (this.wearing('Crystal legs') ? 2 : 0) + (this.wearing('Crystal body') ? 3 : 0);
      maxHit = Math.trunc(maxHit * (40 + crystalPieces) / 40);
    }

    // Specific bonuses that are applied from equipment
    const mattrs = this.monster.attributes;

    // These bonuses do not stack with each other
    if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      const factor = <Factor>[buffs.forinthrySurge ? 27 : 24, 20];
      maxHit = this.trackFactor(DetailKey.MAX_HIT_FORINTHRY_SURGE, maxHit, factor);
    } else if (this.wearing(['Salve amulet (e)', 'Salve amulet(ei)']) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_SALVE, maxHit, [6, 5]);
    } else if (this.wearing(['Salve amulet', 'Salve amulet(i)']) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_SALVE, maxHit, [7, 6]);
    } else if (this.isWearingBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_BLACK_MASK, maxHit, [7, 6]);
    }

    if (this.wearing(['Arclight', 'Emberlight']) && mattrs.includes(MonsterAttribute.DEMON)) {
      maxHit = this.trackAddFactor(DetailKey.MAX_HIT_DEMONBANE, maxHit, this.demonbaneFactor(70));
    }
    if (this.wearing(['Bone claws', 'Burning claws']) && mattrs.includes(MonsterAttribute.DEMON)) {
      maxHit = this.trackAddFactor(DetailKey.MAX_HIT_DEMONBANE, maxHit, this.demonbaneFactor(5));
    }
    if (this.isWearingTzhaarWeapon() && this.isWearingObsidian()) {
      const obsidianBonus = this.trackFactor(DetailKey.MAX_HIT_OBSIDIAN, baseMax, [1, 10]);
      maxHit = this.trackAdd(DetailKey.MAX_HIT_OBSIDIAN, maxHit, obsidianBonus);
    }
    if (this.wearing('Dragon hunter lance') && mattrs.includes(MonsterAttribute.DRAGON)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, maxHit, [6, 5]);
    }
    if (this.wearing('Dragon hunter wand') && mattrs.includes(MonsterAttribute.DRAGON)) {
      // still applies to dhw when wand bashing
      maxHit = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, maxHit, [7, 5]);
    }
    if (this.isWearingKeris() && mattrs.includes(MonsterAttribute.KALPHITE)) {
      if (this.wearing('Keris partisan of amascut')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_KERIS, maxHit, [115, 100]);
      } else {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_KERIS, maxHit, [133, 100]);
      }
    }
    if (this.wearing('Barronite mace') && mattrs.includes(MonsterAttribute.GOLEM)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_GOLEMBANE, maxHit, [23, 20]);
    }
    if (this.wearing('Granite hammer') && mattrs.includes(MonsterAttribute.GOLEM)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_GOLEMBANE, maxHit, [13, 10]);
    }
    if (this.isRevWeaponBuffApplicable()) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_REV_WEAPON, maxHit, [3, 2]);
    }
    if (this.wearing(['Silverlight', 'Darklight', 'Silverlight (dyed)']) && mattrs.includes(MonsterAttribute.DEMON)) {
      maxHit = this.trackAddFactor(DetailKey.MAX_HIT_DEMONBANE, maxHit, this.demonbaneFactor(60));
    }
    if (this.wearing('Leaf-bladed battleaxe') && mattrs.includes(MonsterAttribute.LEAFY)) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_LEAFY, maxHit, [47, 40]);
    }
    if (this.wearing('Colossal blade')) {
      maxHit = this.trackAdd(DetailKey.MAX_HIT_COLOSSALBLADE, maxHit, Math.min(this.monster.size * 2, 10));
    }

    if (this.isWearingRatBoneWeapon() && mattrs.includes(MonsterAttribute.RAT)) {
      // applies before inq, tested 2024-01-25, str level 99 str gear 112
      maxHit = this.trackAdd(DetailKey.MAX_HIT_RATBANE, maxHit, 10);
    }
    // Inquisitor's armour set gives bonuses when using the crush attack style
    if (style.type === 'crush') {
      let inqBonus = 0;
      if (this.wearing("Inquisitor's great helm")) {
        inqBonus += 1;
      }
      if (this.wearing("Inquisitor's hauberk")) {
        inqBonus += 2;
      }
      if (this.wearing("Inquisitor's plateskirt")) {
        inqBonus += 2;
      }

      if (inqBonus > 0) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_INQ, maxHit, [200 + inqBonus, 200]);
      }
    }

    if (this.isWearingFang()) {
      const shrink = Math.trunc(maxHit * 3 / 20);
      minHit = this.track(DetailKey.MIN_HIT_FANG, shrink);
      if (this.opts.usingSpecialAttack) {
        // not reduced during spec, but min hit is changed as usual
        this.track(DetailKey.MAX_HIT_SPEC, maxHit);
      } else {
        maxHit = this.trackAdd(DetailKey.MAX_HIT_FANG, maxHit, -shrink);
      }
    }

    if (this.getsObligatorPassive() && this.monster.size >= 2) {
      // todo placement? mostly relative to inq bonus / is it post-roll?
      const bonus = this.monster.size === 2 ? 20 : 40;
      maxHit = this.trackFactor(DetailKey.MAX_HIT_OBLIGATOR, maxHit, [100 + bonus, 100]);
    }

    if (this.opts.usingSpecialAttack) {
      if (this.isWearingGodsword()) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_GODSWORD_SPEC, maxHit, [11, 10]);
      }

      if (this.wearing(['Bandos godsword', 'Saradomin sword'])) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [11, 10]);
      } else if (this.wearing(['Armadyl godsword', 'Dragon sword', 'Dragon longsword', "Saradomin's blessed sword"])) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [5, 4]);
      } else if (this.wearing(['Dragon mace', 'Dragon warhammer', 'Arkan blade'])) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [3, 2]);
      } else if (this.wearing('Voidwaker')) {
        minHit = this.trackFactor(DetailKey.MIN_HIT_SPEC, maxHit, [1, 2]);
        maxHit = this.trackAdd(DetailKey.MAX_HIT_SPEC, maxHit, minHit);
      } else if (this.wearing(['Dragon halberd', 'Crystal halberd'])) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [11, 10]);
      } else if (this.wearing('Dragon dagger')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [23, 20]);
      } else if (this.wearing('Abyssal dagger')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [17, 20]);
      } else if (this.wearing('Abyssal bludgeon')) {
        const prayerMissing = Math.max(-this.player.boosts.prayer, 0);
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [100 + (prayerMissing / 2), 100]);
      } else if (this.wearing('Barrelchest anchor')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [110, 100]);
      } else if (this.isWearingBloodMoonSet()) {
        // the minimum hit from the blog did not make it into the game
        // https://discord.com/channels/324132423636090880/434286997360738305/1551904700293713971
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [5, 4]);
      } else if (this.wearing('Soulreaper axe')) {
        const stacks = Math.max(0, Math.min(5, this.player.buffs.soulreaperStacks));
        minHit = this.trackFactor(DetailKey.MIN_HIT_SPEC, maxHit, [6 * stacks, 100]);
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [100 + 6 * stacks, 100]);
      }
    }

    if (this.monster.name === 'Respiratory system') {
      minHit = this.trackAdd(DetailKey.REPIRATORY_SYSTEM_MIN_HIT, minHit, Math.trunc(maxHit / 2));
    }

    if (this.monster.version?.includes('Glyphic Attenuation')) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_GLYPHIC, maxHit, this.getGlyphicAttenuationFactor());
    }

    return [minHit, maxHit];
  }

  private getPlayerMaxRangedAttackRoll() {
    const { style } = this.player;

    let effectiveLevel: number = this.track(DetailKey.PLAYER_ACCURACY_LEVEL, this.player.skills.ranged + this.player.boosts.ranged);
    for (const p of this.getCombatPrayers('factorAccuracy')) {
      const factor = p.factorAccuracy!;
      effectiveLevel = this.trackFactor(DetailKey.PLAYER_ACCURACY_LEVEL_PRAYER, effectiveLevel, factor);
    }

    if (style.stance === 'Accurate') {
      effectiveLevel += 3;
    }

    effectiveLevel += 8;

    if (this.isWearingRangedVoid()) {
      effectiveLevel = Math.trunc(effectiveLevel * 11 / 10);
    }

    let attackRoll = effectiveLevel * (this.player.offensive.ranged + 64);

    if (this.isWearingCrystalBow()) {
      const crystalPieces = (this.wearing('Crystal helm') ? 1 : 0) + (this.wearing('Crystal legs') ? 2 : 0) + (this.wearing('Crystal body') ? 3 : 0);
      attackRoll = Math.trunc(attackRoll * (20 + crystalPieces) / 20);
    }

    // Specific bonuses that are applied from equipment
    const mattrs = this.monster.attributes;
    const { buffs } = this.player;

    if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      const factor = <Factor>[buffs.forinthrySurge ? 27 : 24, 20];
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_FORINTHRY_SURGE, attackRoll, factor);
    } else if (this.wearing('Salve amulet(ei)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      attackRoll = Math.trunc(attackRoll * 6 / 5);
    } else if (this.wearing('Salve amulet(i)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      attackRoll = Math.trunc(attackRoll * 7 / 6);
    } else if (this.isWearingImbuedBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      attackRoll = Math.trunc(attackRoll * 23 / 20);
    }

    if (this.wearing('Twisted bow')) {
      const cap = mattrs.includes(MonsterAttribute.XERICIAN) ? 350 : 250;
      const tbowMagic = Math.min(cap, Math.max(this.monster.skills.magic, this.monster.offensive.magic));
      attackRoll = PlayerVsNPCCalc.tbowScaling(attackRoll, tbowMagic, true);
      if (P2_WARDEN_IDS.includes(this.monster.id)) {
        // Game update on 2023-06-21 caused this bonus to be applied twice at P2 Wardens
        attackRoll = PlayerVsNPCCalc.tbowScaling(attackRoll, tbowMagic, true);
      }
    }
    if (this.isRevWeaponBuffApplicable()) {
      attackRoll = Math.trunc(attackRoll * 3 / 2);
    }
    if (this.wearing('Dragon hunter crossbow') && mattrs.includes(MonsterAttribute.DRAGON)) {
      // TODO: https://twitter.com/JagexAsh/status/1647928422843273220 for max_hit seems to be additive now
      attackRoll = Math.trunc(attackRoll * 13 / 10);
    }
    if (this.player.equipment.weapon?.category === EquipmentCategory.CHINCHOMPA) {
      const distance = Math.min(7, Math.max(1, this.player.buffs.chinchompaDistance));

      let numerator: number = 4;
      if (style.name === 'Short fuse') {
        if (distance >= 7) {
          numerator = 2;
        } else if (distance >= 4) {
          numerator = 3;
        }
      } else if (style.name === 'Medium fuse') {
        if (distance < 4 || distance >= 7) {
          numerator = 3;
        }
      } else if (style.name === 'Long fuse') {
        if (distance < 4) {
          numerator = 2;
        } else if (distance < 7) {
          numerator = 3;
        }
      }

      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_CHINCHOMPA, attackRoll, [numerator, 4]);
    }

    if (this.wearing('Scorching bow') && mattrs.includes(MonsterAttribute.DEMON)) {
      attackRoll = this.trackAddFactor(DetailKey.PLAYER_ACCURACY_DEMONBANE, attackRoll, this.demonbaneFactor(30));
    }

    if (this.opts.usingSpecialAttack) {
      if (this.wearing(['Zaryte crossbow', 'Webweaver bow']) || this.isWearingBlowpipe()) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [2, 1]);
      } else if (this.isWearingMsb()) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [10, 7]);
      } else if (this.wearing(['Heavy ballista', 'Light ballista'])) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [5, 4]);
      } else if (this.wearing('Tonalztics of Ralos')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [150, 100]);
      }
    }

    if (TITAN_BOSS_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'Out of Melee Range') {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_TITANS_RANGED, attackRoll, [6, 1]);
    }

    return attackRoll;
  }

  /**
   * Get the player's max ranged hit
   */
  private getPlayerMaxRangedHit(): MinMax {
    const { style } = this.player;

    let effectiveLevel: number = this.player.skills.ranged + this.player.boosts.ranged;
    const scalesWithStr: boolean = this.wearing(['Eclipse atlatl', "Hunter's spear"]);
    if (scalesWithStr) {
      // atlatl uses strength instead of ranged skill, melee strength bonus, and melee buff from slayer helmet/salve, but works with ranged void
      effectiveLevel = this.player.skills.str + this.player.boosts.str;
    }
    this.track(DetailKey.DAMAGE_LEVEL, effectiveLevel);

    if (this.wearing('Holy water')) {
      if (!this.monster.attributes.includes(MonsterAttribute.DEMON)) {
        // can't be used against non-demons
        return [0, 0];
      }

      // similar to msb + mlb + seercull below
      effectiveLevel = this.trackAdd(DetailKey.DAMAGE_EFFECTIVE_LEVEL_HOLY_WATER, effectiveLevel, 10);

      const str = 64 + this.player.equipment.weapon!.bonuses.ranged_str;
      let maxHit = this.trackMaxHitFromEffective(DetailKey.MAX_HIT_BASE, effectiveLevel, str);

      if (this.monster.attributes.includes(MonsterAttribute.DEMON)) {
        maxHit = this.trackAddFactor(DetailKey.MAX_HIT_DEMONBANE, maxHit, this.demonbaneFactor(60));
      }
      if (this.monster.name === 'Nezikchened') {
        maxHit = this.trackAdd(DetailKey.MAX_HIT_NEZIKCHENED, maxHit, 5);
      }

      return [0, maxHit];
    }

    if ((this.opts.usingSpecialAttack && (this.isWearingMsb() || this.isWearingMlb() || this.wearing('Seercull'))) || this.isWearingOgreBow()) {
      // why +10 when that's not used anywhere else? who knows
      effectiveLevel += 10;

      // ignores other gear
      const bonusStr = this.player.equipment.ammo?.bonuses.ranged_str || 0;
      const maxHit = Math.trunc((effectiveLevel * (bonusStr + 64) + 320) / 640);

      // end early, it ignores all other gear and bonuses
      return [0, maxHit];
    }

    for (const p of this.getCombatPrayers()) {
      if (p.name === 'Sharp Eye' && effectiveLevel <= 20) {
        // force 1 level gain
        effectiveLevel = this.trackAdd(DetailKey.DAMAGE_LEVEL_PRAYER, effectiveLevel, 1);
      } else {
        effectiveLevel = this.trackFactor(DetailKey.DAMAGE_LEVEL_PRAYER, effectiveLevel, p.factorStrength!);
      }
    }

    if (style.stance === 'Accurate') {
      effectiveLevel += 3;
    }

    effectiveLevel += 8;

    if (this.isWearingEliteRangedVoid()) {
      effectiveLevel = Math.trunc(effectiveLevel * 9 / 8);
    } else if (this.isWearingRangedVoid()) {
      effectiveLevel = Math.trunc(effectiveLevel * 11 / 10);
    }

    const bonusStr = scalesWithStr ? this.player.bonuses.str : this.player.bonuses.ranged_str;
    const baseMax = this.trackMaxHitFromEffective(DetailKey.MAX_HIT_BASE, effectiveLevel, 64 + bonusStr);
    let [minHit, maxHit]: MinMax = [0, baseMax];

    // tested this in-game, slayer helmet (i) + crystal legs + crystal body + bowfa, on accurate, no rigour, 99 ranged
    // max hit is 36, but would be 37 if placed after slayer helm
    if (this.isWearingCrystalBow()) {
      const crystalPieces = (this.wearing('Crystal helm') ? 1 : 0) + (this.wearing('Crystal legs') ? 2 : 0) + (this.wearing('Crystal body') ? 3 : 0);
      maxHit = Math.trunc(maxHit * (40 + crystalPieces) / 40);
    }

    const mattrs = this.monster.attributes;
    let needRevWeaponBonus = this.isRevWeaponBuffApplicable();
    let needDragonbane = this.wearing('Dragon hunter crossbow') && mattrs.includes(MonsterAttribute.DRAGON);
    let needDemonbane = this.wearing('Scorching bow') && mattrs.includes(MonsterAttribute.DEMON);

    // Specific bonuses that are applied from equipment
    const { buffs } = this.player;
    if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      const factor = <Factor>[buffs.forinthrySurge ? 27 : 24, 20];
      maxHit = this.trackFactor(DetailKey.MAX_HIT_FORINTHRY_SURGE, maxHit, factor);
    } else if ((this.wearing('Salve amulet(ei)') || (scalesWithStr && this.wearing('Salve amulet (e)'))) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      maxHit = Math.trunc(maxHit * 6 / 5);
    } else if ((this.wearing('Salve amulet(i)') || (scalesWithStr && this.wearing('Salve amulet'))) && mattrs.includes(MonsterAttribute.UNDEAD)) {
      maxHit = Math.trunc(maxHit * 7 / 6);
    } else if (scalesWithStr && this.isWearingBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      maxHit = Math.trunc(maxHit * 7 / 6);
    } else if (this.isWearingImbuedBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      let numerator = 23;
      // these are additive with slayer only
      if (needRevWeaponBonus) {
        needRevWeaponBonus = false;
        numerator += 10;
      }
      if (needDragonbane) {
        needDragonbane = false;
        numerator += 5;
      }
      if (needDemonbane) {
        needDemonbane = false;
        numerator += 6;
      }
      maxHit = this.trackFactor(DetailKey.MAX_HIT_BLACK_MASK, maxHit, [numerator, 20]);
    }

    if (this.wearing('Twisted bow')) {
      const cap = mattrs.includes(MonsterAttribute.XERICIAN) ? 350 : 250;
      const tbowMagic = Math.min(cap, Math.max(this.monster.skills.magic, this.monster.offensive.magic));
      maxHit = PlayerVsNPCCalc.tbowScaling(maxHit, tbowMagic, false);
    }

    // multiplicative if not with slayer helm
    if (needRevWeaponBonus) {
      maxHit = Math.trunc(maxHit * 3 / 2);
    }
    if (needDragonbane) {
      maxHit = Math.trunc(maxHit * 5 / 4);
    }
    if (needDemonbane) {
      maxHit = this.trackAddFactor(DetailKey.MAX_HIT_DEMONBANE, maxHit, this.demonbaneFactor(30));
    }

    if (this.isWearingRatBoneWeapon() && mattrs.includes(MonsterAttribute.RAT)) {
      maxHit = this.trackAdd(DetailKey.MAX_HIT_RATBANE, maxHit, 10);
    }

    if (this.wearing('Tonalztics of Ralos')) {
      // rolls 75% of max hit, but can hit twice
      // double hit is implemented in hit distribution
      const maxReduction = Math.trunc(maxHit * 1 / 4);
      maxHit = this.trackAdd(DetailKey.MAX_HIT_TONALZTICS, maxHit, -maxReduction);
    }

    if (this.opts.usingSpecialAttack) {
      if (this.isWearingBlowpipe()) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [3, 2]);
      } else if (this.wearing('Webweaver bow')) {
        const maxReduction = Math.trunc(maxHit * 6 / 10);
        maxHit = this.trackAdd(DetailKey.MAX_HIT_SPEC, maxHit, -maxReduction);
      } else if (this.wearing(['Heavy ballista', 'Light ballista'])) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [5, 4]);
      }
    }

    if (this.opts.usingSpecialAttack) {
      if (this.wearing('Dark bow')) {
        const descentOfDragons = this.wearing('Dragon arrow');
        minHit = this.track(DetailKey.MIN_HIT_SPEC, descentOfDragons ? 8 : 5);
        const dmgFactor = descentOfDragons ? 15 : 13;
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [dmgFactor, 10]);
      }
    }

    if (P2_WARDEN_IDS.includes(this.monster.id)) {
      [minHit, maxHit] = this.applyP2WardensDamageModifier([minHit, maxHit]);
    }

    if (this.monster.name === 'Respiratory system') {
      minHit = this.trackAdd(DetailKey.REPIRATORY_SYSTEM_MIN_HIT, minHit, Math.trunc(maxHit / 2));
    }

    if (this.monster.version?.includes('Glyphic Attenuation')) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_GLYPHIC, maxHit, this.getGlyphicAttenuationFactor());
    }

    return [minHit, maxHit];
  }

  private getPlayerMaxMagicAttackRoll() {
    const { style } = this.player;

    let effectiveLevel: number = this.track(DetailKey.PLAYER_ACCURACY_LEVEL, this.player.skills.magic + this.player.boosts.magic);
    for (const p of this.getCombatPrayers('factorAccuracy')) {
      effectiveLevel = this.trackFactor(DetailKey.PLAYER_ACCURACY_LEVEL_PRAYER, effectiveLevel, p.factorAccuracy!);
    }

    if (style.stance === 'Accurate') {
      effectiveLevel += 2;
    }

    effectiveLevel += 9;

    if (this.isWearingMagicVoid()) {
      effectiveLevel = Math.trunc(effectiveLevel * 29 / 20);
    }

    // Specific bonuses that are applied from equipment
    const mattrs = this.monster.attributes;
    const { buffs } = this.player;
    const magicBonus = this.player.offensive.magic;

    const baseRoll = effectiveLevel * (magicBonus + 64);
    let attackRoll = baseRoll;

    let additiveBonus = 0;
    let blackMaskBonus = false;
    if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      additiveBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_FORINTHRY_SURGE, additiveBonus, buffs.forinthrySurge ? 35 : 20);
    } else if (this.wearing('Salve amulet(ei)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      additiveBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_SALVE, additiveBonus, 20);
    } else if (this.wearing('Salve amulet(i)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      additiveBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_SALVE, additiveBonus, 15);
    } else if (this.isWearingImbuedBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      blackMaskBonus = true;
    }

    if (this.wearing("Efaritay's aid") && isVampyre(mattrs) && this.isWearingSilverWeapon()) {
      // https://x.com/JagexAsh/status/1792829802996498524
      additiveBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_EFARITAY, additiveBonus, 15);
    }

    if (this.isWearingSmokeStaff() && this.player.spell?.spellbook === 'standard') {
      // https://twitter.com/JagexAsh/status/1791070064369647838
      additiveBonus = this.trackAdd(DetailKey.PLAYER_ACCURACY_SMOKE_BATTLESTAFF, additiveBonus, 10);
    }

    if (additiveBonus !== 0) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_ROLL_MAGIC_PERCENT, attackRoll, [100 + additiveBonus, 100]);
    }

    if (mattrs.includes(MonsterAttribute.DRAGON)) {
      // this still applies to dhl and dhcb when autocasting
      if (this.wearing('Dragon hunter crossbow')) {
        attackRoll = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, attackRoll, [13, 10]);
      } else if (this.wearing('Dragon hunter lance')) {
        attackRoll = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, attackRoll, [6, 5]);
      } else if (this.wearing('Dragon hunter wand')) {
        attackRoll = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, attackRoll, [7, 4]);
      }
    }

    if (blackMaskBonus) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_BLACK_MASK, attackRoll, [23, 20]);
    }

    if (this.player.spell?.name.includes('Demonbane') && mattrs.includes(MonsterAttribute.DEMON)) {
      let demonbanePercent = buffs.markOfDarknessSpell ? 40 : 20;
      if (this.wearing('Purging staff')) {
        demonbanePercent *= 2;
      }
      attackRoll = this.trackAddFactor(DetailKey.PLAYER_ACCURACY_DEMONBANE, attackRoll, this.demonbaneFactor(demonbanePercent));
    }
    if (this.isRevWeaponBuffApplicable()) {
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_REV_WEAPON, attackRoll, [3, 2]);
    }
    if (this.wearing('Tome of Water') && (this.getSpellement() === 'water' || isBindSpell(this.player.spell))) { // todo does this go here?
      attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_TOME, attackRoll, [6, 5]);
    }

    if (this.opts.usingSpecialAttack) {
      if (this.isWearingAccursedSceptre()) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [3, 2]);
      } else if (this.wearing('Volatile Nightmare staff')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [3, 2]);
      } else if (this.wearing('Eye of Ayak')) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [2, 1]);
      } else if (this.wearing("Zorya's tome")) {
        attackRoll = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPEC, attackRoll, [250, 100]);
      }
    }

    const spellement = this.getSpellement();
    const weakness = this.getMonsterWeakness();
    if (spellement && spellement === weakness?.element) {
      const bonus = this.trackFactor(DetailKey.PLAYER_ACCURACY_SPELLEMENT_BONUS, baseRoll, [weakness.severity, 100]);
      attackRoll = this.trackAdd(DetailKey.PLAYER_ACCURACY_SPELLEMENT, attackRoll, bonus);
    }

    return attackRoll;
  }

  /**
   * Get the player's max magic hit
   */
  private getPlayerMaxMagicHit(): MinMax {
    let [minHit, maxHit]: MinMax = [0, 0];
    const magicLevel = this.player.skills.magic + this.player.boosts.magic;
    const { spell } = this.player;

    // Specific bonuses that are applied from equipment
    const mattrs = this.monster.attributes;
    const { buffs } = this.player;

    if (spell) {
      maxHit = getSpellMaxHit(this.player);
      if (spell?.name === 'Magic Dart') {
        if (this.wearing("Slayer's staff (e)") && this.isSlayerMonster() && buffs.onSlayerTask) {
          maxHit = Math.trunc(13 + magicLevel / 6);
        } else {
          maxHit = Math.trunc(10 + magicLevel / 10);
        }
      }
    } else if (this.wearing('Starter staff')) {
      maxHit = 8;
    } else if (this.wearing(['Trident of the Seas', 'Trident of the Seas (e)'])) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3 - 5));
    } else if (this.wearing("Thammaron's sceptre")) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3 - 8));
    } else if (this.wearing('Accursed sceptre') || (this.wearing('Accursed sceptre (a)') && this.opts.usingSpecialAttack)) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3 - 6));
    } else if (this.wearing(['Trident of the Swamp', 'Trident of the Swamp (e)'])) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3 - 2));
    } else if (this.wearing(['Sanguinesti staff', 'Holy sanguinesti staff'])) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3));
    } else if (this.wearing('Dawnbringer')) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3 - 2));
      if (this.opts.usingSpecialAttack) { // guaranteed hit between 75-150, ignores bonuses
        return [75, 150];
      }
    } else if (this.wearing("Tumeken's shadow")) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3) + 1);
    } else if (this.wearing('Eye of Ayak')) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3) - 6);
    } else if (this.wearing("Zorya's tome")) {
      maxHit = Math.max(1, Math.trunc(magicLevel / 3) - 10);
    } else if (this.wearing('Warped sceptre')) {
      maxHit = Math.max(1, Math.trunc((8 * magicLevel + 96) / 37));
    } else if (this.wearing('Bone staff')) {
      // although the +10 is technically a ratbane bonus, the weapon can't be used against non-rats
      // and shows this max hit against the combat dummy as well
      maxHit = Math.max(1, Math.trunc(magicLevel / 3) - 5) + 10;
    } else if (this.wearing('Eldritch Nightmare staff') && this.opts.usingSpecialAttack) {
      maxHit = Math.max(1, Math.min(44, Math.trunc((99 + 44 * magicLevel) / 99)));
    } else if (this.wearing('Volatile Nightmare staff') && this.opts.usingSpecialAttack) {
      maxHit = Math.max(1, Math.min(58, Math.trunc((99 + 58 * magicLevel) / 99)));
    } else if (this.wearing(['Crystal staff (basic)', 'Corrupted staff (basic)'])) {
      maxHit = 23;
    } else if (this.wearing(['Crystal staff (attuned)', 'Corrupted staff (attuned)'])) {
      maxHit = 31;
    } else if (this.wearing(['Crystal staff (perfected)', 'Corrupted staff (perfected)'])) {
      maxHit = 39;
    } else if (this.wearing('Swamp lizard')) {
      maxHit = Math.trunc((magicLevel * (56 + 64) + 320) / 640);
    } else if (this.wearing('Orange salamander')) {
      maxHit = Math.trunc((magicLevel * (59 + 64) + 320) / 640);
    } else if (this.wearing('Red salamander')) {
      maxHit = Math.trunc((magicLevel * (77 + 64) + 320) / 640);
    } else if (this.wearing('Black salamander')) {
      maxHit = Math.trunc((magicLevel * (92 + 64) + 320) / 640);
    } else if (this.wearing('Tecu salamander')) {
      maxHit = Math.trunc((magicLevel * (104 + 64) + 320) / 640);
    }

    if (maxHit === 0) {
      // at this point either they've selected a 0-dmg spell
      // or they picked a staff-casting option without choosing a spell
      return [0, 0];
    }
    this.track(DetailKey.MAX_HIT_BASE, maxHit);

    if (this.opts.usingSpecialAttack && this.wearing('Eye of Ayak')) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [13, 10]);
    }

    if (this.wearing('Chaos gauntlets') && spell?.name.toLowerCase()
      .includes('bolt')) {
      maxHit += 3;
    }
    if (this.isChargeSpellApplicable()) {
      maxHit += 10;
    }
    if (this.hasMatchingElementalAmulet()) {
      maxHit += 2;
    }

    // We need the basehit value for the elemental bonus later.
    const baseMax = maxHit;
    let magicDmgBonus = this.player.bonuses.magic_str;

    if (this.isWearingSmokeStaff() && spell?.spellbook === 'standard') {
      magicDmgBonus += 100;
    }

    let blackMaskBonus = false;
    if (this.wearing('Salve amulet(ei)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      magicDmgBonus += 200;
    } else if (this.wearing('Salve amulet(i)') && mattrs.includes(MonsterAttribute.UNDEAD)) {
      magicDmgBonus += 150;
    } else if (this.wearing('Amulet of avarice') && this.monster.name.startsWith('Revenant')) {
      magicDmgBonus += buffs.forinthrySurge ? 350 : 200;
    } else if (this.isWearingImbuedBlackMask() && this.isSlayerMonster() && buffs.onSlayerTask) {
      blackMaskBonus = true;
    }

    for (const p of this.getCombatPrayers('magicDamageBonus')) {
      magicDmgBonus += p.magicDamageBonus!;
    }

    maxHit = this.trackAddFactor(DetailKey.MAX_HIT_MAGIC_DMG, maxHit, [magicDmgBonus, 1000]);

    if (blackMaskBonus) {
      maxHit = Math.trunc(maxHit * 23 / 20);
    }

    if (this.wearing('Dawnbringer')) {
      maxHit = Math.max(2, Math.trunc(maxHit / 2));
    }

    if (mattrs.includes(MonsterAttribute.DRAGON)) {
      // this still applies to dhl and dhcb when autocasting
      if (this.wearing('Dragon hunter lance')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, maxHit, [6, 5]);
      } else if (this.wearing('Dragon hunter wand')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, maxHit, [7, 5]);
      } else if (this.wearing('Dragon hunter crossbow')) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_DRAGONHUNTER, maxHit, [5, 4]);
      }
    }

    if (this.isRevWeaponBuffApplicable()) {
      maxHit = Math.trunc(maxHit * 3 / 2);
    }

    if (this.opts.usingSpecialAttack) {
      if (this.isWearingAccursedSceptre()) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [3, 2]);
      } else if (this.wearing("Zorya's tome")) {
        maxHit = this.trackFactor(DetailKey.MAX_HIT_SPEC, maxHit, [160, 100]);
      }
    }

    const spellement = this.getSpellement();
    const weakness = this.getMonsterWeakness();
    if (spellement && spellement === weakness?.element) {
      maxHit += Math.trunc(baseMax * (weakness.severity / 100));
    }

    if (this.player.buffs.usingSunfireRunes && canUseSunfireRunes(this.player.spell)) {
      // sunfire runes are applied pre-tome
      minHit = this.trackFactor(DetailKey.MIN_HIT_SUNFIRE, maxHit, [1, 10]);
    }

    if ((this.wearing('Tome of Fire') && this.player.equipment.shield?.version === 'Charged' && this.getSpellement() === 'fire')
      || (this.wearing('Tome of Water') && this.player.equipment.shield?.version === 'Charged' && this.getSpellement() === 'water')
       || (this.wearing('Tome of Earth') && this.player.equipment.shield?.version === 'Charged' && this.getSpellement() === 'earth')) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_TOME, maxHit, [11, 10]);
    }

    if (P2_WARDEN_IDS.includes(this.monster.id)) {
      [minHit, maxHit] = this.applyP2WardensDamageModifier([minHit, maxHit]);
    }

    if (this.monster.name === 'Respiratory system') {
      minHit = this.trackAdd(DetailKey.REPIRATORY_SYSTEM_MIN_HIT, minHit, Math.trunc(maxHit / 2));
    }

    if (this.monster.version?.includes('Glyphic Attenuation')) {
      maxHit = this.trackFactor(DetailKey.MAX_HIT_GLYPHIC, maxHit, this.getGlyphicAttenuationFactor());
    }

    return [minHit, maxHit];
  }

  /**
   * Get the "combat" prayers for the current combat style. These are prayers that aren't overheads.
   */
  private getCombatPrayers(filter: keyof PrayerData = 'factorStrength'): PrayerData[] {
    const style = this.player.style.type;

    let prayers = this.player.prayers.map((p) => PrayerMap[p]);
    if (this.isUsingMeleeStyle()) {
      prayers = prayers.filter((p) => p.combatStyle === 'melee');
    } else if (style === 'ranged') {
      prayers = prayers.filter((p) => p.combatStyle === 'ranged');
    } else {
      prayers = prayers.filter((p) => p.combatStyle === 'magic');
    }

    return prayers.filter((p) => p[filter]);
  }

  /**
   * Get the min and max hit for this loadout, which is based on the player's current combat style.
   * Don't use this for player-facing values! Use `getMax()`
   */
  getMinAndMax(): MinMax {
    if (this.player.style.stance !== 'Manual Cast' && this.isAmmoInvalid()) {
      return [0, 0];
    }

    const style = this.player.style.type;

    let minMax: MinMax = [0, 0];
    if (this.isUsingMeleeStyle()) {
      minMax = this.getPlayerMaxMeleeHit();
    }
    if (style === 'ranged') {
      minMax = this.getPlayerMaxRangedHit();
    }
    if (style === 'magic') {
      minMax = this.getPlayerMaxMagicHit();
    }

    if (minMax[0] > minMax[1]) {
      minMax[1] = minMax[0];
    }

    // some cursed (literally, cursed amulet of magic) stuff throws this off
    if (minMax[0] <= 0) {
      minMax[0] = 0;
    }
    if (minMax[1] <= 0) {
      minMax[1] = 0;
    }

    this.track(DetailKey.MIN_HIT_FINAL, minMax[0]);
    this.track(DetailKey.MAX_HIT_FINAL, minMax[1]);
    return minMax;
  }

  /**
   * Get the max attack roll for this loadout, which is based on the player's current combat style
   */
  public getMaxAttackRoll() {
    if (this.opts.overrides?.attackRoll !== undefined) {
      return this.track(DetailKey.PLAYER_ACCURACY_ROLL_FINAL, this.opts.overrides?.attackRoll);
    }

    if (this.player.style.stance !== 'Manual Cast' && this.isAmmoInvalid()) {
      return this.track(DetailKey.PLAYER_ACCURACY_ROLL_FINAL, 0.0);
    }

    const style = this.player.style.type;
    let atkRoll = 0;
    if (this.isUsingMeleeStyle()) {
      atkRoll = this.getPlayerMaxMeleeAttackRoll();
    }
    if (style === 'ranged') {
      atkRoll = this.getPlayerMaxRangedAttackRoll();
    }
    if (style === 'magic') {
      atkRoll = this.getPlayerMaxMagicAttackRoll();
    }

    return this.track(DetailKey.PLAYER_ACCURACY_ROLL_FINAL, atkRoll);
  }

  public getDisplayHitChance(): number {
    let hitChance = this.getHitChance();

    if (hitChance === 1.0 || hitChance === 0.0) {
      // probably a special effect
      return hitChance;
    }

    const atk = this.getMaxAttackRoll();
    const def = this.getNPCDefenceRoll();

    const isMaggotKingMeleePunish = this.isUsingMeleeStyle()
      && MAGGOT_KING_ID.includes(this.monster.id)
      && this.monster.inputs.phase === 'Melee Punish'
      && this.player.style.type === 'crush';

    if (isMaggotKingMeleePunish) {
      const reducedDefRoll = this.trackFactor(DetailKey.NPC_DEFENCE_ROLL_MAGGOT_PUNISH, def, [15, 100]);
      hitChance = this.noInitSubCalc(
        this.player,
        this.monster,
        {
          overrides: {
            defenceRoll: reducedDefRoll,
          },
        },
      ).getHitChance();
    }

    if (this.player.style.type === 'magic' && this.wearing('Brimstone ring')) {
      const effectHitChance = this.track(
        DetailKey.PLAYER_ACCURACY_BRIMSTONE,
        BaseCalc.getNormalAccuracyRoll(atk, Math.trunc(def * 9 / 10)),
      );

      hitChance = 0.75 * hitChance + 0.25 * effectHitChance;
    }

    return hitChance;
  }

  public getHitChance() {
    if (this.opts.overrides?.accuracy) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, this.opts.overrides.accuracy);
    }

    if (GUARANTEED_ACCURACY_MONSTERS.includes(this.monster.id)) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (DOOM_OF_MOKHAIOTL_IDS.includes(this.monster.id) && this.monster.inputs.phase !== 'Normal') {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (VERZIK_P1_IDS.includes(this.monster.id) && this.wearing('Dawnbringer')) {
      this.track(DetailKey.PLAYER_ACCURACY_DAWNBRINGER, 1.0);
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (P2_WARDEN_IDS.includes(this.monster.id)) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    // Giant rat (Scurrius)
    if (this.monster.id === 7223 && this.player.style.stance !== 'Manual Cast') {
      this.track(DetailKey.PLAYER_ACCURACY_SCURRIUS_RAT, 1.0);
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (this.monster.name === 'Tormented Demon' && this.monster.inputs.phase !== 'Shielded') {
      this.track(DetailKey.PLAYER_ACCURACY_TD, 1.0);
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    // Ice elemental (Royal Titans) Fire elemental (Royal Titans)
    if (TITAN_ELEMENTAL_IDS.includes(this.monster.id) && this.player.style.type === 'magic') {
      let accuracy = Math.min(1.0, Math.max(0, this.player.offensive.magic) / 100 + 0.3);
      if (this.isWearingEliteMagicVoid() || this.isWearingMagicVoid()) {
        accuracy = Math.min(1.0, accuracy * 1.45);
      }
      this.track(DetailKey.PLAYER_ACCURACY_ROYAL_TITAN_ELEMENTAL, accuracy);
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, accuracy);
    }

    // Eclipse Moon clone phase
    if (ECLIPSE_MOON_IDS.includes(this.monster.id) && this.monster.version === 'Clone' && this.isUsingMeleeStyle()) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (this.player.style.type === 'magic' && ALWAYS_MAX_HIT_MONSTERS.magic.includes(this.monster.id)) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }
    if (this.player.style.type === 'ranged' && ALWAYS_MAX_HIT_MONSTERS.ranged.includes(this.monster.id)) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }
    if (this.isUsingMeleeStyle() && ALWAYS_MAX_HIT_MONSTERS.melee.includes(this.monster.id)) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (this.opts.usingSpecialAttack && this.wearing(['Voidwaker', 'Dawnbringer'])) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (this.opts.usingSpecialAttack && (this.wearing('Seercull') || this.isWearingMlb())) {
      if (this.isAmmoInvalid()) {
        return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 0.0);
      }
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    if (this.monster.name === 'Acidic Araxyte' || this.monster.name === 'Mirrorback Araxyte') {
      if (this.player.equipment.weapon?.name === 'Noxious halberd') {
        return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
      }
      if (this.player.style.type === 'ranged' && getHighestOffensiveStyle(this.player.offensive) === 'ranged' && !this.isAmmoInvalid() && (this.wearing(['Heavy ballista', 'Light ballista']) || this.player.equipment.weapon?.category === EquipmentCategory.CROSSBOW)) {
        return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
      }
      if (this.player.style.type === 'crush' && getHighestOffensiveStyle(this.player.offensive) === 'crush') {
        return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
      }
    }

    if (BORK_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'Stunned' && this.isUsingMeleeStyle()) {
      return this.track(DetailKey.PLAYER_ACCURACY_FINAL, 1.0);
    }

    const atk = this.getMaxAttackRoll();
    const def = this.getNPCDefenceRoll();

    let hitChance = this.track(
      DetailKey.PLAYER_ACCURACY_BASE,
      BaseCalc.getNormalAccuracyRoll(atk, def),
    );

    if (this.isSunspearFinisher()) {
      return this.track(
        DetailKey.PLAYER_ACCURACY_SUNSPEAR,
        BaseCalc.getFixedAttackHitChance(atk, def),
      );
    }

    const fangAccuracy = this.isWearingFang() && this.player.style.type === 'stab';
    if (fangAccuracy) {
      if (TOMBS_OF_AMASCUT_MONSTER_IDS.includes(this.monster.id)) {
        hitChance = this.track(DetailKey.PLAYER_ACCURACY_FANG_TOA, 1 - (1 - hitChance) ** 2);
      } else {
        hitChance = this.track(
          DetailKey.PLAYER_ACCURACY_FANG,
          BaseCalc.getFangAccuracyRoll(atk, def),
        );
      }
    }

    if (this.wearing('Confliction gauntlets') && this.player.style.type === 'magic' && !this.player.equipment.weapon?.isTwoHanded) {
      hitChance = this.track(DetailKey.PLAYER_ACCURACY_CONFLICTION_GAUNTLETS, BaseCalc.getConflictionGauntletsAccuracyRoll(atk, def));
    }

    // According to Mod Ash on the OSRS Discord, monsters with a magic accuracy threshold for freezes work like this:
    //   - min accuracy roll (m) = (base_magic + 9) * (0 + 64)
    //   - max accuracy roll (M) = (base_magic + 9) * (threshold + 64)
    //   - player's max accuracy roll (a) = this.getMaxAttackRoll() (i.e., normal max accuracy roll with everything included)
    //   a >= M -> 100% hit chance
    //   a < m -> 0% hit chance
    //   m <= a < M -> hit chance scales linearly as (a - m + 1) / (M - m)
    const threshold = FREEZE_THRESHOLD_NPCS[this.monster.id];
    if (threshold !== undefined && this.isUsingFreeze()) {
      const level = this.player.skills.magic + 9;
      const minRoll = level * 64;
      const maxRoll = level * (threshold + 64);

      hitChance = this.track(
        DetailKey.PLAYER_ACCURACY_FREEZE_THRESHOLD,
        Math.max(0, Math.min(1, (atk - minRoll + 1) / (maxRoll - minRoll))),
      );
    }

    return this.track(DetailKey.PLAYER_ACCURACY_FINAL, hitChance);
  }

  public getDoTExpected(): number {
    let ret: number = 0;
    if (this.opts.usingSpecialAttack) {
      if (this.wearing(['Bone claws', 'Burning claws']) && !this.isImmuneToNormalBurns()) {
        ret = burningClawDoT(this.getHitChance());
      } else if (this.wearing('Scorching bow') && !this.isImmuneToNormalBurns()) {
        ret = this.monster.attributes.includes(MonsterAttribute.DEMON) ? 5 : 1;
      } else if (this.wearing('Arkan blade') && !this.isImmuneToNormalBurns()) {
        ret = 10 * this.getHitChance();
      }
    }

    if (ret !== 0) {
      this.track(DetailKey.DOT_EXPECTED, ret);
    }
    return ret;
  }

  public getDoTMax(): number {
    let ret: number = 0;
    if (this.opts.usingSpecialAttack) {
      if (this.wearing(['Bone claws', 'Burning claws']) && !this.isImmuneToNormalBurns()) {
        ret = 29;
      } else if (this.wearing('Scorching bow') && !this.isImmuneToNormalBurns()) {
        ret = this.monster.attributes.includes(MonsterAttribute.DEMON) ? 5 : 1;
      } else if (this.wearing('Arkan blade') && !this.isImmuneToNormalBurns()) {
        ret = 10;
      }
    }

    if (ret !== 0) {
      this.track(DetailKey.DOT_MAX, ret);
    }
    return ret;
  }

  public getMax(): number {
    return this.getDistribution().getMax() + this.getDoTMax();
  }

  public getExpectedDamage(): number {
    return this.getDistribution().getExpectedDamage() + this.getDoTExpected();
  }

  public getDistribution(): AttackDistribution {
    if (this.memoizedDist === undefined) {
      this.memoizedDist = this.getDistributionImpl();
      this.trackDist(DetailKey.DIST_FINAL, this.memoizedDist);
    }

    return this.memoizedDist;
  }

  private getDistributionImpl(): AttackDistribution {
    let attackerDist = this.getAttackerDist();

    let styleType = this.player.style.type;
    if (this.opts.usingSpecialAttack && this.wearing('Voidwaker')) {
      styleType = 'magic';
    }

    if (MAD_ANGEL_IDS.includes(this.monster.id) && (this.monster.inputs.phase === 'Sword Cleave' || this.monster.inputs.phase === 'Perfect Lightning')) {
      attackerDist = attackerDist.firstHitAccurate();
      if (this.monster.inputs.phase === 'Perfect Lightning') {
        attackerDist = attackerDist.firstHitMax();
      } else if (this.monster.inputs.phase === 'Sword Cleave' && this.player.equipment.weapon?.name !== 'Dual macuahuitl') {
        const minimum = this.trackFactor(DetailKey.MIN_HIT_MAD_ANGEL, attackerDist.getMax(), [1, 2]);
        attackerDist = attackerDist.firstHitMinimum(minimum);
      }
    }

    const npcDist = attackerDist.transform(this.applyNpcTransforms(styleType));

    if (process.env.NEXT_PUBLIC_HIT_DIST_SANITY_CHECK) {
      npcDist.dists.forEach((hitDist, ix) => {
        const sumAccuracy = sum(hitDist.hits, (wh) => wh.probability);
        const fractionalDamage = some(hitDist.hits, (wh) => some(wh.hitsplats, (h) => !Number.isInteger(h.damage)));
        if (Math.abs(sumAccuracy - 1.0) > 0.00001 || fractionalDamage) {
          console.warn(`Post-NPC hit dist [${this.opts.loadoutName}#${ix}] failed sanity check!`, { sumAccuracy, fractionalDamage, hitDist });
        }
      });
    }

    return npcDist;
  }

  private getAttackerDist(): AttackDistribution {
    const mattrs = this.monster.attributes;
    let acc = this.getHitChance();
    const [min, max] = this.getMinAndMax();
    const style = this.player.style.type;

    if (max === 0) {
      return new AttackDistribution([new HitDistribution([new WeightedHit(1.0, [Hitsplat.INACCURATE])])]);
    }

    const isMaggotKingMeleePunish = MAGGOT_KING_ID.includes(this.monster.id)
      && this.monster.inputs.phase === 'Melee Punish'
      && style === 'crush';
    const isMultiHitMeleeWeapon = this.isWearingScythe() || this.isWearingTwoHitWeapon() || this.wearing('Dual macuahuitl');

    // the maggot king punish only grants bonus accuracy to the first hit of multi-hit weapons,
    // so we need to preserve the original accuracy value for those weapons to apply to the other hits
    const baseAccuracy = acc;
    if (isMaggotKingMeleePunish) {
      const normalDefRoll = this.getNPCDefenceRoll();
      const reducedDefRoll = Math.trunc(normalDefRoll * 15 / 100);
      acc = this.noInitSubCalc(
        this.player,
        this.monster,
        { overrides: { defenceRoll: reducedDefRoll } },
      ).getHitChance();
    }

    // standard linear
    const standardHitDist = HitDistribution.linear(acc, min, max);
    let dist = new AttackDistribution([standardHitDist]);

    // Monsters that always die in one hit no matter what
    if (ONE_HIT_MONSTERS.includes(this.monster.id)) {
      return new AttackDistribution([
        HitDistribution.single(1.0, [new Hitsplat(this.monster.skills.hp)]),
      ]);
    }

    if (this.wearing('Sunspear') && this.opts.usingSpecialAttack) {
      // In-game testing shows that the spec hits are consistent with adding 1 after the 70% factor
      const effectDmg = Math.trunc(max * 7 / 10) + 1;
      this.track(DetailKey.MAX_HIT_SPEC, effectDmg, `(${max} * 7 / 10) + 1 = ${effectDmg}`);

      // In-game testing also shows that vampyrebane bonuses are applied on top of this, so we don't
      // want to return the dist early
      dist = new AttackDistribution([
        HitDistribution.single(acc, [new Hitsplat(effectDmg)]),
      ]);
    }

    if (this.monster.name === 'Respiratory system' && this.isUsingDemonbane()) {
      return new AttackDistribution([
        HitDistribution.single(acc, [new Hitsplat(this.monster.skills.hp)]),
      ]);
    }

    if (style === 'ranged' && this.wearing('Tonalztics of Ralos') && this.player.equipment.weapon?.version === 'Charged') {
      // roll two independent hits
      if (!this.opts.usingSpecialAttack) {
        dist = new AttackDistribution([standardHitDist, standardHitDist]);
      } else {
        // the defence reduction from the first hit applies to the second hit,
        // so we need a full subcalc with the new defence value to determine the dist
        const loweredDefHitAccuracy = this.noInitSubCalc(this.player, scaleMonster({
          ...this.baseMonster,
          inputs: {
            ...this.baseMonster.inputs,
            defenceReductions: {
              ...this.baseMonster.inputs.defenceReductions,
              tonalztic: this.baseMonster.inputs.defenceReductions.tonalztic + 1,
            },
          },
        })).getHitChance();

        const loweredDefHitDist = HitDistribution.linear(loweredDefHitAccuracy, min, max);
        dist = dist.transform((firstHit) => {
          const firstHitDist = HitDistribution.single(1.0, [firstHit]);
          const secondHitDist = firstHit.accurate ? loweredDefHitDist : standardHitDist;
          return firstHitDist.zip(secondHitDist);
        });
      }
    }

    if (this.getsObligatorPassive()) {
      // todo can't wait to learn how this interacts with min hits next leagues
      const rerolls = 2
        + (this.monster.defensive.stab > this.monster.defensive.crush ? 1 : 0)
        + (this.monster.defensive.slash > this.monster.defensive.crush ? 1 : 0);

      for (let i = 1; i < rerolls; i++) {
        dist = dist.transform(linearMaxTransformer(max), { transformInaccurate: false });
      }
    }

    if (this.isUsingMeleeStyle() && this.wearing('Crimson kisten') && this.opts.usingSpecialAttack) {
      const effectDist = new HitDistribution([]);
      effectDist.addHit(new WeightedHit((1 - acc) ** 4, [Hitsplat.INACCURATE]));

      for (let i = 0; i < 4; i++) {
        // chance that exactly (i+1) accuracy rolls passed
        const chanceThisProc = binomal(acc, i + 1, 4);

        // Jagex stated the max hit would be reduced by 1 if all four accuracy rolls passed
        // This is not implemented in the game. Unknown if this is a bug or the implementation changed
        const effectMin = Math.trunc(max * (70 + (i * 20)) / 100);
        const effectMax = Math.trunc(max * (110 + (i * 20)) / 100);
        if (i === 0) { this.track(DetailKey.MIN_HIT_SPEC, effectMin, `${max} * 70 / 100 = ${effectMin}`); }
        if (i === 3) { this.track(DetailKey.MAX_HIT_SPEC, effectMax, `${max} * 170 / 100 = ${effectMax}`); }

        effectDist.addHits(
          HitDistribution.linear(1.0, effectMin, effectMax)
            .scaleProbability(chanceThisProc)
            .hits,
        );
      }

      dist = new AttackDistribution([effectDist]);
    }

    if (this.isUsingMeleeStyle() && this.wearing('Gadderhammer') && mattrs.includes(MonsterAttribute.SHADE)) {
      dist = new AttackDistribution([
        new HitDistribution([
          ...standardHitDist.scaleProbability(0.95).scaleDamage(5, 4).hits,
          ...standardHitDist.scaleProbability(0.05).scaleDamage(2).hits,
        ]),
      ]);
    }

    if (style === 'ranged' && this.wearing('Dark bow')) {
      dist = new AttackDistribution([standardHitDist, standardHitDist]);
      if (this.opts.usingSpecialAttack) {
        dist = dist.transform(flatLimitTransformer(48, min));
      }
    }

    let accurateZeroApplicable: boolean = true;
    if (this.opts.usingSpecialAttack) {
      if (this.wearing('Dragon claws')) {
        accurateZeroApplicable = false;
        dist = dClawDist(acc, max);
      } else if (this.wearing(['Bone claws', 'Burning claws'])) {
        accurateZeroApplicable = false;
        dist = burningClawSpec(acc, max);
      }
    }

    if (this.opts.usingSpecialAttack && this.wearing(['Dragon halberd', 'Crystal halberd']) && this.monster.size > 1) {
      const secondHitAttackRoll = Math.trunc(this.getMaxAttackRoll() * 3 / 4);
      const secondHitAcc = this.noInitSubCalc(
        this.player,
        this.monster,
        { overrides: { attackRoll: secondHitAttackRoll } },
      ).getHitChance();

      dist = new AttackDistribution([standardHitDist, HitDistribution.linear(secondHitAcc, min, max)]);
    }

    // simple multi-hit specs
    if (this.opts.usingSpecialAttack) {
      let hitCount = 1;
      if (this.wearing(['Dragon dagger', 'Dragon knife', 'Rosewood blowpipe']) || this.isWearingMsb()) {
        hitCount = 2;
      } else if (this.wearing('Webweaver bow')) {
        hitCount = 4;
      }

      if (hitCount !== 1) {
        dist = new AttackDistribution(Array(hitCount).fill(standardHitDist));
      }
    }

    if (this.opts.usingSpecialAttack && this.wearing('Abyssal dagger')) {
      const secondHit = HitDistribution.linear(1.0, min, max);
      dist = dist.transform((h) => new HitDistribution([new WeightedHit(1.0, [h])]).zip(secondHit), { transformInaccurate: false });
    }

    if (this.opts.usingSpecialAttack && this.wearing('Saradomin sword')) {
      const magicHit = HitDistribution.linear(1.0, 1, 16);
      dist = dist.transform(
        (h) => {
          if (h.accurate && !IMMUNE_TO_MAGIC_DAMAGE_NPC_IDS.includes(this.monster.id)) {
            return new HitDistribution([new WeightedHit(1.0, [h])]).zip(magicHit);
          }
          return new HitDistribution([new WeightedHit(1.0, [h, Hitsplat.INACCURATE])]);
        },
      );
    }

    if (this.opts.usingSpecialAttack && this.wearing('Granite hammer')) {
      dist = dist.transform(flatAddTransformer(5), { transformInaccurate: true });
    }

    if (this.opts.usingSpecialAttack && this.wearing('Purging staff')) {
      // todo(wgs): does this require the correct runes or only the level of each demonbane spell?
    }

    if (this.isUsingMeleeStyle() && this.isWearingVeracs()) {
      dist = new AttackDistribution([
        new HitDistribution([
          ...standardHitDist.scaleProbability(0.75).hits,
          ...HitDistribution.linear(1.0, 1, max + 1).scaleProbability(0.25).hits,
        ]),
      ]);
    }

    if (style === 'ranged' && this.isWearingKarils()) {
      // 25% chance to deal a second hitsplat at half the damage of the first (flat, not rolled)
      dist = dist.transform(
        (h) => new HitDistribution([
          new WeightedHit(0.75, [h]),
          new WeightedHit(0.25, [h, new Hitsplat(Math.trunc(h.damage / 2))]),
        ]),
        { transformInaccurate: false },
      );
    }

    if (this.monster.name === 'Acidic Araxyte' || this.monster.name === 'Mirrorback Araxyte') {
      if (this.player.equipment.weapon?.name === 'Noxious halberd') {
        return new AttackDistribution([HitDistribution.single(1.0, [new Hitsplat(max)])]);
      }
      if (style === 'ranged' && getHighestOffensiveStyle(this.player.offensive) === 'ranged' && (this.wearing(['Heavy ballista', 'Light ballista']) || this.player.equipment.weapon?.category === EquipmentCategory.CROSSBOW)) {
        return new AttackDistribution([HitDistribution.single(1.0, [new Hitsplat(max)])]);
      }
      if (style === 'crush' && getHighestOffensiveStyle(this.player.offensive) === 'crush') {
        return new AttackDistribution([HitDistribution.single(1.0, [new Hitsplat(max)])]);
      }
    }

    if (this.isUsingMeleeStyle() && this.isWearingScythe()) {
      const hits: HitDistribution[] = [];
      for (let i = 0; i < Math.min(Math.max(this.monster.size, 1), 3); i++) {
        const splatMax = Math.trunc(max / (2 ** i));
        const splatAcc = i === 0 ? acc : baseAccuracy;
        let splatDist = HitDistribution.linear(splatAcc, min, Math.max(min, splatMax));
        if (isMaggotKingMeleePunish && i === 0) {
          splatDist = splatDist.scaleDamage(150, 100);
        }

        hits.push(splatDist);
      }
      dist = new AttackDistribution(hits);
    }

    if (this.isUsingMeleeStyle() && this.wearing('Dual macuahuitl')) {
      const firstMax = Math.trunc(max / 2);
      const secondMax = max - firstMax;
      let firstHit = new AttackDistribution([HitDistribution.linear(acc, min, Math.max(min, firstMax))]);

      if (isMaggotKingMeleePunish) {
        firstHit = firstHit.scaleDamage(150, 100);
      }

      if (MAD_ANGEL_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'Sword Cleave') {
        const minimum = this.trackFactor(DetailKey.MIN_HIT_MAD_ANGEL, firstMax, [1, 2]);
        firstHit = firstHit.firstHitMinimum(minimum);
      }

      const secondHit = HitDistribution.linear(baseAccuracy, min, Math.max(min, secondMax));
      // the special attack rolls accuracy independently for each hitsplat
      // https://discord.com/channels/324132423636090880/434286997360738305/1551904700293713971
      const independentAccuracy = this.opts.usingSpecialAttack && this.isWearingBloodMoonSet();
      dist = firstHit.transform(
        (h) => {
          if (h.accurate || independentAccuracy) {
            return new HitDistribution([new WeightedHit(1.0, [h])]).zip(secondHit);
          }
          return new HitDistribution([new WeightedHit(1.0, [h, Hitsplat.INACCURATE])]);
        },
      );
    }

    if (this.isUsingMeleeStyle() && this.isWearingTwoHitWeapon()) {
      const firstMax = Math.trunc(max / 2);
      const secondMax = max - firstMax;
      let firstDist = HitDistribution.linear(acc, min, Math.max(min, firstMax));

      if (isMaggotKingMeleePunish) {
        firstDist = firstDist.scaleDamage(150, 100);
      }

      dist = new AttackDistribution([
        firstDist,
        HitDistribution.linear(baseAccuracy, min, Math.max(min, secondMax)),
      ]);
    }

    if (this.isUsingMeleeStyle() && this.isWearingKeris() && mattrs.includes(MonsterAttribute.KALPHITE)) {
      dist = new AttackDistribution([
        new HitDistribution([
          ...standardHitDist.scaleProbability(50.0 / 51.0).hits,
          ...standardHitDist.scaleProbability(1.0 / 51.0).scaleDamage(3).hits,
        ]),
      ]);
    }

    if (this.isUsingMeleeStyle() && GUARDIAN_IDS.includes(this.monster.id) && this.player.equipment.weapon?.category === EquipmentCategory.PICKAXE) {
      // just the level required to wield
      const pickBonuses: { [k: string]: number } = {
        'Bronze pickaxe': 1,
        'Iron pickaxe': 1,
        'Steel pickaxe': 6,
        'Black pickaxe': 11,
        'Mithril pickaxe': 21,
        'Adamant pickaxe': 31,
        'Rune pickaxe': 41,
        'Gilded pickaxe': 41,
        // crystal is same as dpick https://twitter.com/JagexAsh/status/1155820855076802560
      };

      // https://twitter.com/JagexAsh/status/1007600220358742021
      const pickBonus = pickBonuses[this.player.equipment.weapon.name] || 61; // there's a lot of dpick variants
      const factor = 50 + this.player.skills.mining + pickBonus;
      const divisor = 150;

      this.track(DetailKey.GUARDIANS_DMG_BONUS, factor / divisor);
      dist = dist.transform(multiplyTransformer(factor, divisor));
    }

    if (this.wearing(['Sanguinesti staff', 'Holy sanguinesti staff'])) {
      dist = dist.transform(
        (h) => new HitDistribution([
          new WeightedHit(0.8, [h]),
          new WeightedHit(0.2, [new Hitsplat(h.damage + 8, h.accurate)]),
        ]),
        { transformInaccurate: false },
      );
    }

    if (this.player.buffs.markOfDarknessSpell && this.player.spell?.name.includes('Demonbane') && mattrs.includes(MonsterAttribute.DEMON)) {
      const demonbaneFactor = this.wearing('Purging staff') ? 50 : 25;
      dist = dist.transform(
        (h) => HitDistribution.single(1.0, [new Hitsplat(
          h.damage + Math.trunc(Math.trunc(h.damage * demonbaneFactor / 100) * this.demonbaneVulnerability() / 100),
          h.accurate,
        )]),
      );
    }

    if (this.player.style.type === 'magic' && this.isWearingAhrims()) {
      dist = dist.transform(
        (h) => new HitDistribution([
          new WeightedHit(0.75, [h]),
          new WeightedHit(0.25, [new Hitsplat(Math.trunc(h.damage * 13 / 10), h.accurate)]),
        ]),
      );
    }

    if (this.tdUnshieldedBonusApplies()) {
      const bonusDmg = Math.max(0, this.getAttackSpeed() ** 2 - 16);
      dist = dist.transform(
        flatAddTransformer(bonusDmg),
        { transformInaccurate: false },
      );
    }

    if (this.isUsingMeleeStyle() && this.isWearingDharok()) {
      const newMax = this.player.skills.hp;
      const curr = this.player.skills.hp + this.player.boosts.hp;
      dist = dist.scaleDamage(10000 + (newMax - curr) * newMax, 10000);
    }

    if (this.isUsingMeleeStyle() && this.isWearingBerserkerNecklace() && this.isWearingTzhaarWeapon()) {
      dist = dist.scaleDamage(6, 5);
    }

    if (isMaggotKingMeleePunish && !isMultiHitMeleeWeapon) {
      dist = dist.scaleDamage(150, 100);
    }

    // all this vampyre stuff was tested methodically by @jmyaeger, many thanks!
    // there is still a consideration that this behaviour may be unintentional,
    // but it has been in the game long enough that we are implementing it anyway
    if (isVampyre(mattrs)) {
      // efaritay's bonus only applies if we can deal uncapped damage
      const efaritay = this.wearing("Efaritay's aid");
      const doEfaritay = (d: AttackDistribution) => (efaritay ? d.scaleDamage(11, 10) : d);

      if (this.wearing(['Blisterwood flail', 'Hallowed flail', 'Blisterwood stake'])) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(125, 100);
      } else if (this.wearing('Sunspear')) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(150, 100);
      } else if (this.wearing('Blisterwood sickle')) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(23, 20);
      } else if (this.wearing('Ivandis flail')) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(6, 5);
      } else if (this.wearing('Rod of Ivandis') && !mattrs.includes(MonsterAttribute.VAMPYRE_3)) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(11, 10);
      } else if (this.isWearingSilverWeapon() && mattrs.includes(MonsterAttribute.VAMPYRE_1)) {
        dist = doEfaritay(dist);
        dist = dist.scaleDamage(11, 10);
      }
      // also relevant:
      // * half damage against t2 by non-ivandis weapons with efaritay's, in applyNpcTransforms
      // * no damage against t2 by non-ivandis weapons without efaritay's, in isImmune
      // * no damage against t3 by non-blisterwood weapons, in isImmune
    }

    // bolt effects
    const boltContext: BoltContext = {
      maxHit: max,
      rangedLvl: this.player.skills.ranged + this.player.boosts.ranged,
      zcb: this.wearing('Zaryte crossbow'),
      spec: this.opts.usingSpecialAttack,
      kandarinDiary: this.player.buffs.kandarinDiary,
      ascensions: this.wearing('Ascension crossbows'),
      monster: this.monster,
    };
    if (this.player.style.type === 'ranged' && this.player.equipment.weapon?.category === EquipmentCategory.CROSSBOW) {
      if (this.wearing(['Opal bolts (e)', 'Opal dragon bolts (e)'])) {
        dist = dist.transform(opalBolts(boltContext));
      } else if (this.wearing(['Pearl bolts (e)', 'Pearl dragon bolts (e)'])) {
        dist = dist.transform(pearlBolts(boltContext));
      } else if (this.wearing(['Diamond bolts (e)', 'Diamond dragon bolts (e)', 'Diamond ascension bolts (e)'])) {
        dist = dist.transform(diamondBolts(boltContext));
      } else if (this.wearing(['Dragonstone bolts (e)', 'Dragonstone dragon bolts (e)'])) {
        dist = dist.transform(dragonstoneBolts(boltContext));
      } else if (this.wearing(['Onyx bolts (e)', 'Onyx dragon bolts (e)', 'Onyx ascension bolts (e)']) && !mattrs.includes(MonsterAttribute.UNDEAD)) {
        dist = dist.transform(onyxBolts(boltContext));
      }
    }

    if (this.player.spell && this.player.spell.max_hit === 0) {
      // don't raise things like bind
      accurateZeroApplicable = false;
    }

    if (
      this.player.style.type === 'ranged'
      && this.player.equipment.ammo?.name.includes('Seeking')
      && ammoApplicability(this.player.equipment.weapon?.id, this.player.equipment.ammo?.id) === AmmoApplicability.INCLUDED
    ) {
      dist = dist.transform(
        (h) => HitDistribution.single(1.0, [new Hitsplat(Math.max(h.damage, 3), h.accurate)]),
        { transformInaccurate: false },
      );
    }

    // raise accurate 0s to 1
    if (accurateZeroApplicable) {
      dist = dist.transform(
        (h) => HitDistribution.single(1.0, [new Hitsplat(Math.max(h.damage, 1))]),
        { transformInaccurate: false },
      );
    }

    if (this.player.style.type === 'magic' && this.player.spell?.spellbook === 'standard') {
      const twinflameCompat = ['Bolt', 'Blast', 'Wave'].some((spellClass) => this.player.spell?.name.includes(spellClass) ?? false);
      if ((this.wearing('Twinflame staff') && twinflameCompat)) {
        dist = dist.transform(
          (h) => HitDistribution.single(1.0, [
            new Hitsplat(h.damage),
            new Hitsplat(Math.trunc(h.damage * 4 / 10)),
          ]),
        );
      }
    }

    // we apply corp earlier than other limiters,
    // and rubies later than other bolts,
    // since corp takes full ruby bolt effect damage but reduced damage from bolts otherwise
    if (this.monster.name === 'Corporeal Beast' && !this.isWearingCorpbaneWeapon()) {
      dist = dist.transform(divisionTransformer(2));
    }

    if (this.player.style.type === 'ranged' && this.player.equipment.weapon?.category === EquipmentCategory.CROSSBOW) {
      const currentHp = this.player.skills.hp + this.player.boosts.hp;
      if (this.wearing(['Ruby bolts (e)', 'Ruby dragon bolts (e)']) && currentHp >= 10) {
        dist = dist.transform(rubyBolts(boltContext));
      }
    }

    if (this.player.style.type === 'magic' && this.wearing('Brimstone ring') && !this.opts.overrides.defenceRoll) {
      const effectChance = 0.25;
      const effectDef = this.trackFactor(DetailKey.NPC_DEFENCE_BRIMSTONE, this.getNPCDefenceRoll(), [9, 10]);
      const effectDist = this.noInitSubCalc(this.player, this.monster, {
        loadoutName: `${this.opts.loadoutName}/brimstone`,
        overrides: {
          defenceRoll: effectDef,
        },
      }).getAttackerDist();

      const zippedDists = [];
      for (let i = 0; i < dist.dists.length; i++) {
        zippedDists.push(
          new HitDistribution([
            ...dist.dists[i]
              .scaleProbability(1 - effectChance)
              .hits,
            ...effectDist.dists[i]
              .scaleProbability(effectChance)
              .hits,
          ]),
        );
      }
      dist = new AttackDistribution(zippedDists).flatten();
    }

    // monsters that are always max hit no matter what
    if ((this.player.style.type === 'magic' && ALWAYS_MAX_HIT_MONSTERS.magic.includes(this.monster.id))
          || (this.isUsingMeleeStyle() && ALWAYS_MAX_HIT_MONSTERS.melee.includes(this.monster.id))
          || (this.player.style.type === 'ranged' && ALWAYS_MAX_HIT_MONSTERS.ranged.includes(this.monster.id))) {
      if (YAMA_VOID_FLARE_IDS.includes(this.monster.id) && this.player.buffs.markOfDarknessSpell && this.player.spell?.name.includes('Demonbane')) {
        const demonbaneFactor = this.wearing('Purging staff') ? 50 : 25;
        return new AttackDistribution([HitDistribution.single(1.0, [new Hitsplat(max + Math.trunc(Math.trunc(max * demonbaneFactor / 100) * this.demonbaneVulnerability() / 100))])]);
      }

      if (this.wearing(['Sanguinesti staff', 'Holy sanguinesti staff'])) {
        return new AttackDistribution([new HitDistribution([
          new WeightedHit(0.8, [new Hitsplat(dist.getMax() - 8)]),
          new WeightedHit(0.2, [new Hitsplat(dist.getMax())]),
        ])]);
      }

      return new AttackDistribution([HitDistribution.single(1.0, [new Hitsplat(dist.getMax())])]);
    }

    if (process.env.NEXT_PUBLIC_HIT_DIST_SANITY_CHECK) {
      dist.dists.forEach((hitDist, ix) => {
        const sumAccuracy = sum(hitDist.hits, (wh) => wh.probability);
        const fractionalDamage = some(hitDist.hits, (wh) => some(wh.hitsplats, (h) => !Number.isInteger(h.damage)));
        if (Math.abs(sumAccuracy - 1.0) > 0.00001 || fractionalDamage) {
          console.warn(`Hit dist [${this.opts.loadoutName}#${ix}] failed sanity check!`, { sumAccuracy, fractionalDamage, hitDist });
        }
      });
    }

    return dist;
  }

  private npcTransformCache: { [k in Exclude<CombatStyleType, null>]?: HitTransformer } = {};

  applyNpcTransforms(styleType: CombatStyleType): HitTransformer {
    const cached = this.npcTransformCache[styleType!];
    if (cached) {
      return cached;
    }

    if (this.isImmune(styleType)) {
      this.npcTransformCache[styleType!] = () => HitDistribution.single(1.0, [Hitsplat.INACCURATE]);
      return this.npcTransformCache[styleType!]!;
    }

    const mattrs = this.monster.attributes;
    const relevantEffects: ([HitTransformer] | [HitTransformer, TransformOpts])[] = [];

    if (this.monster.name === 'Zulrah') {
      // https://twitter.com/JagexAsh/status/1745852774607183888
      relevantEffects.push([cappedRerollTransformer(50, 5, 45)]);
    }
    if (this.monster.name === 'Fragment of Seren') {
      // https://twitter.com/JagexAsh/status/1375037874559721474
      relevantEffects.push([linearMinTransformer(2, 22)]);
    }
    if (['Kraken', 'Cave kraken'].includes(this.monster.name) && styleType === 'ranged') {
      // https://twitter.com/JagexAsh/status/1699360516488011950
      relevantEffects.push([divisionTransformer(7, 1)]);
    }
    if (VERZIK_P1_IDS.includes(this.monster.id) && !this.wearing('Dawnbringer')) {
      const limit = this.isUsingMeleeStyle() ? 10 : 3;
      relevantEffects.push([linearMinTransformer(limit)]);
    }
    if (TEKTON_IDS.includes(this.monster.id) && styleType === 'magic') {
      relevantEffects.push([divisionTransformer(5, 1)]);
    }
    if (GLOWING_CRYSTAL_IDS.includes(this.monster.id) && styleType === 'magic') {
      relevantEffects.push([divisionTransformer(3)]);
    }
    if ((OLM_MELEE_HAND_IDS.includes(this.monster.id) || OLM_HEAD_IDS.includes(this.monster.id)) && styleType === 'magic') {
      relevantEffects.push([divisionTransformer(3)]);
    }
    if ((OLM_MAGE_HAND_IDS.includes(this.monster.id) || OLM_MELEE_HAND_IDS.includes(this.monster.id)) && styleType === 'ranged') {
      relevantEffects.push([divisionTransformer(3)]);
    }
    if (ICE_DEMON_IDS.includes(this.monster.id) && this.getSpellement() !== 'fire' && !this.isUsingDemonbane()) {
      // https://twitter.com/JagexAsh/status/1133350436554121216
      relevantEffects.push([divisionTransformer(3)]);
    }
    if (this.monster.name === 'Slagilith' && this.player.equipment.weapon?.category !== EquipmentCategory.PICKAXE) {
      // https://twitter.com/JagexAsh/status/1219652159148646401
      relevantEffects.push([divisionTransformer(3)]);
    }
    if (NIGHTMARE_TOTEM_IDS.includes(this.monster.id) && styleType === 'magic') {
      relevantEffects.push([multiplyTransformer(2)]);
    }
    if (['Slash Bash', 'Zogre', 'Skogre'].includes(this.monster.name)) {
      if (this.player.spell?.name === 'Crumble Undead') {
        relevantEffects.push([divisionTransformer(2)]);
      } else if (this.player.style.type !== 'ranged'
        || !this.player.equipment.ammo?.name.includes(' brutal')
        || this.player.equipment.weapon?.name !== 'Comp ogre bow') {
        relevantEffects.push([divisionTransformer(4)]);
      }
    }
    if (BA_ATTACKER_MONSTERS.includes(this.monster.id) && this.player.buffs.baAttackerLevel !== 0) {
      // todo is this pre- or post-roll?
      relevantEffects.push([flatAddTransformer(this.player.buffs.baAttackerLevel), { transformInaccurate: true }]);
    }
    if (this.monster.name === 'Tormented Demon') {
      if (this.monster.inputs.phase !== 'Unshielded' && !this.isUsingDemonbane() && !this.isUsingAbyssal()) {
        // 20% damage reduction when not using demonbane or abyssal
        // todo floor of 1?
        relevantEffects.push([multiplyTransformer(4, 5, 1)]);
      }
    }
    if (mattrs.includes(MonsterAttribute.VAMPYRE_2) && !this.wearingVampyrebane(MonsterAttribute.VAMPYRE_2)) {
      if (this.wearing("Efaritay's aid")) {
        relevantEffects.push([divisionTransformer(2)]);
      } else if (this.isWearingSilverWeapon()) {
        relevantEffects.push([flatLimitTransformer(10)]);
      }
    }
    if (HUEYCOATL_TAIL_IDS.includes(this.monster.id)) {
      const crush = styleType === 'crush'
        && this.player.offensive.crush > this.player.offensive.slash
        && this.player.offensive.crush > this.player.offensive.stab;
      const earth = this.getSpellement() === 'earth';

      // crush and earth spells have a higher limiter
      relevantEffects.push([linearMinTransformer((crush || earth) ? 9 : 4)]);

      // and crush also gets misses turned into 1s
      if (crush) {
        relevantEffects.push([(h) => {
          if (h.damage > 0) {
            return HitDistribution.single(1.0, [h]);
          }
          return HitDistribution.single(1.0, [new Hitsplat(1)]);
        }]);
      }
    }
    if (HUEYCOATL_PHASE_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'With Pillar') {
      relevantEffects.push([multiplyTransformer(13, 10)]);
    }

    if (ABYSSAL_SIRE_TRANSITION_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'Transition') {
      relevantEffects.push([divisionTransformer(2)]);
    }

    if (OCELLUS_P3_IDS.includes(this.monster.id) && this.monster.inputs.phase?.startsWith('Phase 4 Explosions')) {
      // weird reduction
      // 2 / attack_speed * damage + (rand() < 0.5 ? 1 : 0)
      const factor = 2 / this.getAttackSpeed(); // no trunc
      relevantEffects.push([(h) => {
        const newDamage = Math.trunc(factor * h.damage);
        return new HitDistribution([
          new WeightedHit(0.5, [new Hitsplat(Math.max(0, newDamage))]),
          new WeightedHit(0.5, [new Hitsplat(Math.max(0, newDamage + 1))]),
        ]);
      }, { transformInaccurate: false }]);
    }

    const flatArmour = this.monster.defensive.flat_armour;
    if (flatArmour && styleType !== 'magic') {
      relevantEffects.push([flatAddTransformer(-flatArmour), { transformInaccurate: false }]);
    }

    const magicResistance = this.monster.defensive.magic_resistance;
    if (magicResistance && styleType === 'magic') {
      relevantEffects.push([flatAddTransformer(-magicResistance), { transformInaccurate: false }]);
    }

    const transformer: HitTransformer = (hitsplat) => {
      let dist = HitDistribution.single(1.0, [hitsplat]);
      for (const t of relevantEffects) {
        dist = dist.wideTransform(t[0], t.length > 1 ? t[1] : DEFAULT_TRANSFORM_OPTS);
      }

      return dist.flatten();
    };
    this.npcTransformCache[styleType!] = transformer;
    return transformer;
  }

  isImmune(styleType: CombatStyleType): boolean {
    const monsterId = this.monster.id;
    const mattrs = this.monster.attributes;

    if (IMMUNE_TO_MAGIC_DAMAGE_NPC_IDS.includes(monsterId) && styleType === 'magic') {
      return true;
    }
    if (IMMUNE_TO_RANGED_DAMAGE_NPC_IDS.includes(monsterId) && styleType === 'ranged') {
      return true;
    }
    if (IMMUNE_TO_MELEE_DAMAGE_NPC_IDS.includes(monsterId) && this.isUsingMeleeStyle()) {
      if (ZULRAH_IDS.includes(monsterId) && this.player.equipment.weapon?.category === EquipmentCategory.POLEARM) return false;
      return true;
    }
    if (mattrs.includes(MonsterAttribute.FLYING) && this.isUsingMeleeStyle()) {
      // Vespula is immune to melee despite flying attribute.
      if (VESPULA_IDS.includes(this.monster.id)) return true;
      if (this.player.equipment.weapon?.category === EquipmentCategory.POLEARM || this.player.equipment.weapon?.category === EquipmentCategory.SALAMANDER) return false;
      return true;
    }
    if (IMMUNE_TO_NON_SALAMANDER_MELEE_DAMAGE_NPC_IDS.includes(monsterId)
      && this.isUsingMeleeStyle()
      && this.player.equipment.weapon?.category !== EquipmentCategory.SALAMANDER) {
      return true;
    }
    if (mattrs.includes(MonsterAttribute.VAMPYRE_3) && !this.wearingVampyrebane(MonsterAttribute.VAMPYRE_3)) {
      return true;
    }
    if (mattrs.includes(MonsterAttribute.VAMPYRE_2) && !this.wearingVampyrebane(MonsterAttribute.VAMPYRE_2) && !this.wearing("Efaritay's aid") && !this.isWearingSilverWeapon()) {
      return true;
    }
    if (GUARDIAN_IDS.includes(monsterId) && (!this.isUsingMeleeStyle() || this.player.equipment.weapon?.category !== EquipmentCategory.PICKAXE)) {
      return true;
    }
    if (mattrs.includes(MonsterAttribute.LEAFY) && !this.isWearingLeafBladedWeapon()) {
      return true;
    }
    if (DOOM_OF_MOKHAIOTL_IDS.includes(monsterId) && this.monster.inputs.phase === 'Shielded' && !this.isUsingDemonbane()) {
      return true;
    }
    if (!mattrs.includes(MonsterAttribute.RAT) && this.isWearingRatBoneWeapon()) {
      return true;
    }
    if (this.monster.name === 'Fire Warrior of Lesarkus'
      && (styleType !== 'ranged' || this.player.equipment.ammo?.name !== 'Ice arrows')) {
      return true;
    }
    if (this.monster.name === 'Fareed') {
      if (styleType === 'magic' && this.getSpellement() !== 'water'
        || (styleType === 'ranged' && !this.player.equipment.ammo?.name?.includes('arrow'))) {
        return true;
      }
    }
    // Eclipse Moon clone is immune to non-melee attacks
    if (ECLIPSE_MOON_IDS.includes(this.monster.id) && this.monster.version === 'Clone' && !this.isUsingMeleeStyle()) {
      return true;
    }
    if (TANGLEFOOT_IDS.includes(this.monster.id) && !(this.wearing(['Magic secateurs', 'Magic secateurs (nz)']) && this.isUsingMeleeStyle())) {
      return true;
    }

    return false;
  }

  /**
   * Returns the player's attack speed.
   */
  public getAttackSpeed(): number {
    return this.player.attackSpeed
      ?? calculateAttackSpeed(this.player, this.monster);
  }

  public getExpectedAttackSpeed() {
    if (OCELLUS_P3_IDS.includes(this.monster.id) && this.monster.inputs.phase === 'Phase 4 Explosions - With Speed-Up') {
      return 2;
    }

    if (this.isWearingBloodMoonSet()) {
      const acc = this.getHitChance();
      const procChance = this.opts.usingSpecialAttack
        ? 1 - ((1 - acc) ** 2) // always if hit
        : (acc / 3) + ((acc * acc) * 2 / 9); // 1/3 per hit;
      return this.getAttackSpeed() - procChance;
    }

    if (this.tdUnshieldedBonusApplies()) {
      return this.getAttackSpeed() - 1;
    }

    if (this.opts.usingSpecialAttack && this.wearing('Eye of Ayak')) {
      return 5;
    }

    return this.getAttackSpeed();
  }

  /**
   * Returns the expected damage per tick, based on the player's attack speed.
   */
  public getDpt() {
    return this.getExpectedDamage() / this.getExpectedAttackSpeed();
  }

  /**
   * Returns the damage-per-second calculation, which is the damage-per-tick divided by the number of seconds per tick.
   */
  public getDps() {
    return this.getDpt() / SECONDS_PER_TICK;
  }

  /**
   * Returns the amount of time (in ticks) that the user can maintain their prayers before running out of prayer points.
   * Does not account for flicking or toggling prayers.
   */
  public getPrayerTicks(): number {
    const drain = sum(this.player.prayers, (p) => PrayerMap[p].drainRate);
    if (drain === 0) {
      return Infinity;
    }

    const drainResistance = 2 * this.player.bonuses.prayer + 60;
    const totalPrayerUnits = this.player.skills.prayer * drainResistance;

    return Math.ceil(totalPrayerUnits / drain);
  }

  /**
   * Returns the amount of time (in seconds) that the user can maintain their prayers before running out of prayer points.
   * Does not account for flicking or toggling prayers.
   */
  public getPrayerDuration(): number {
    return this.getPrayerTicks() * SECONDS_PER_TICK;
  }

  /**
   * Returns the average hits-to-kill calculation.
   */
  public getHtk() {
    const dist = this.getDistribution();
    const hist = dist.asHistogram();
    if (hist === undefined || hist[0] === undefined || hist[0].value === undefined) {
      throw Error('empty hist1');
    }
    const startHp = this.monster.inputs.monsterCurrentHp;
    const max = Math.min(startHp, dist.getMax());
    if (max === 0) {
      return 0;
    }

    const htk = new Float64Array(startHp + 1); // 0 hits left to do if hp = 0

    let currentDist = dist;
    let hitChances = hist; // hitChances[10].value is the chance of an attack dealing exactly 10

    // Work up from 1 hp, since the answer for each hp value is built from the ones below it.
    // htk[hp] is the average number of attacks needed to kill the monster from that hp.
    for (let hp = 1; hp <= startHp; hp++) {
      // For most setups this is the same distribution at every hp, but some change as the monster's
      // hp drops: ruby bolts deal less damage, and Vardorvis loses defence.
      const distAtThisHp = this.getDistributionAtHp(hp);
      if (distAtThisHp !== currentDist) {
        currentDist = distAtThisHp;
        hitChances = currentDist.asHistogram();
      }

      // One attack is always needed. After a hit that doesn't kill, add the average number of
      // attacks still needed from the hp that's left, weighted by the chance of that hit.
      let attacksNeeded = 1.0;
      const highestHit = Math.min(hp, hitChances.length - 1);
      for (let hit = 1; hit <= highestHit; hit++) {
        attacksNeeded += hitChances[hit].value * htk[hp - hit];
      }

      // Attacks that deal 0 make no progress and have to be repeated,
      // e.g. if half of all attacks deal 0, then twice as many are needed.
      const chanceOfDamage = 1 - hitChances[0].value;
      htk[hp] = attacksNeeded / chanceOfDamage;
    }

    return htk[startHp];
  }

  /**
   * Returns the average time-to-kill (in seconds) calculation.
   */
  public getTtk() {
    return this.getHtk() * this.getExpectedAttackSpeed() * SECONDS_PER_TICK;
  }

  public getSpecDps(): number {
    if (this.wearing('Soulreaper axe')) {
      // assumes using spec every time you reach the current stack count
      const ticksPerSpec = this.getAttackSpeed() * this.player.buffs.soulreaperStacks;
      return this.getDps() * this.getExpectedAttackSpeed() / ticksPerSpec;
    }

    const specCost = this.getSpecCost();
    if (!specCost) {
      console.warn(`Expected spec cost for weapon [${this.player.equipment.weapon?.name}] but was not provided`);
      return 0;
    }

    const ticksToRegen = this.wearing('Lightbearer') ? 25 : 50;
    const ticksPerSpec = specCost * (ticksToRegen / 10);
    return this.getDps() * this.getExpectedAttackSpeed() / ticksPerSpec;
  }

  public getWeaponDelayProvider(): WeaponDelayProvider {
    const baseSpeed = this.getAttackSpeed();

    if (this.isWearingBloodMoonSet()) {
      return (wh) => {
        // the special attack always triggers the set effect if either hitsplat hits
        // https://discord.com/channels/324132423636090880/434286997360738305/1551904700293713971
        if (this.opts.usingSpecialAttack && wh.hitsplats.some((s) => s.accurate)) {
          return [[1.0, baseSpeed - 1]];
        }

        let chanceNoEffect = 1.0;
        for (const splat of wh.hitsplats) {
          if (splat.accurate) {
            chanceNoEffect *= 67 / 100;
          } else {
            break;
          }
        }

        return [
          [1 - chanceNoEffect, baseSpeed - 1],
          [chanceNoEffect, baseSpeed],
        ];
      };
    }

    return () => [[1.0, baseSpeed]];
  }

  /**
   * Returns a distribution of times-to-kill (in ticks) to probabilities.
   * Because the result will not be densely populated (unless attack speed is 1),
   * it is an object where keys are tick counts and values are probabilities.
   */
  public getTtkDistribution(): Map<number, number> {
    if (this.getDistribution()
      .getExpectedDamage() === 0) { // todo thralls, allow thrall-only compute?
      return new Map<number, number>();
    }

    // todo thralls, iterMax = ... * max(speed, thrall_speed) // or don't maybe also
    const speed = this.getAttackSpeed();
    const iterMax = TTK_DIST_MAX_ITER_ROUNDS * speed;

    const playerDist = this.getDistribution()
      .singleHitsplat
      .withProbabilisticDelays(this.getWeaponDelayProvider());

    // dist attack-on-specific-tick probabilities
    // todo thralls, append here
    const dists = [playerDist];

    const attackOnTick = dists.map(() => new Float64Array(iterMax + 1));
    attackOnTick.forEach((arr) => {
      arr[1] = 1.0; // we'll always attack with every applicable dist on the first tick (1-indexed)
    });

    // const tickHps = range(0, iterMax + 1).map(() => new Float64Array(this.monster.skills.hp + 1));
    // distribution of health values at current iter step
    const h = iterMax + 20;
    const w = this.monster.skills.hp + 1;
    const tickHpsRoot = new Float64Array(h * w);
    const tickHps = range(0, h)
      .map((i) => tickHpsRoot.subarray(w * i, w * (i + 1)));
    tickHps[1][this.monster.inputs.monsterCurrentHp || this.monster.skills.hp] = 1.0;

    // output map, will be converted at the end
    const ttks = new Map<number, number>();

    // sum of non-zero-health probabilities
    let epsilon = 1.0;

    // if the hit dist depends on hp, we'll have to recalculate it each time, so cache the results to not repeat work
    const recalcDistOnHp = this.distIsCurrentHpDependent(this.player, this.monster);
    const hpHitDists = new Array<DelayedHit[]>(this.monster.skills.hp + 1);
    hpHitDists[this.monster.skills.hp] = playerDist;
    if (recalcDistOnHp) {
      for (let hp = 0; hp <= this.monster.skills.hp; hp++) {
        hpHitDists[hp] = this.distAtHp(playerDist, hp);
      }
    }

    // todo dp backwards from 0 hp?
    // 1. until the amount of hp values remaining above zero is more than our desired epsilon accuracy,
    //    or we reach the maximum iteration rounds
    for (let tick = 1; tick <= iterMax && epsilon >= TTK_DIST_EPSILON; tick++) {
      for (let distIx = 0; distIx < dists.length; distIx++) {
        const distProb = attackOnTick[distIx][tick];
        if (distProb === 0) {
          continue;
        }

        const dist = dists[distIx];

        // 3. for each possible hp value,
        const hps = tickHps[tick];
        for (const [hp, hpProb] of hps.entries()) {
          // this is a bit of a hack, but idk if there's a better way
          const currDist: DelayedHit[] = recalcDistOnHp ? hpHitDists[hp] : dist;
          if (hpProb === 0) {
            continue;
          }

          // 4. for each damage amount possible,
          for (const [wh, delay] of currDist) {
            const dmgProb = wh.probability;
            const dmg = wh.getSum();

            const chanceOfAction = dmgProb * hpProb;
            if (chanceOfAction === 0) {
              continue;
            }

            const newHp = hp - dmg;
            if (newHp <= 0) {
              ttks.set(tick, (ttks.get(tick) || 0) + chanceOfAction);
              epsilon -= chanceOfAction;
            } else {
              tickHps[tick + delay][newHp] += chanceOfAction;
              attackOnTick[distIx][tick + delay] += chanceOfAction;
            }
          }
        }
      }
    }

    return ttks;
  }

  distAtHp(baseDist: DelayedHit[], hp: number): DelayedHit[] {
    const dist = this.getDistributionAtHp(hp);
    if (dist === this.getDistribution()) {
      // nothing changes at this hp, so the caller's existing copy is still right
      return baseDist;
    }

    return dist.zipped.withProbabilisticDelays(this.getWeaponDelayProvider());
  }

  /**
   * Returns the hit distribution for when the monster has the given amount of hp left.
   * This is the same object as {@link getDistribution} if that hp value doesn't change anything.
   *
   * Many hp values give exactly the same distribution. For example, ruby bolts deal 20% of current hp
   * rounded down, which is 80 damage for anything from 400 to 404 hp. So each distribution is saved under
   * a description of everything that can change it (see {@link describeHpEffects}), and reused when the
   * same description comes up again.
   *
   * Why not something simpler? Time for one average kill time, using ruby bolts except at Vardorvis:
   *
   *                                          Duke     Araxxor   Vorkath   Vardorvis
   *   1. always use the starting hp's dist   4 ms     8 ms      6 ms      4 ms
   *   2. new distribution for every hp       91 ms    188 ms    193 ms    121 ms
   *   3. reuse saved ones (this code)        21 ms    22 ms     27 ms     15 ms
   *   4. only recalculate the ruby damage    3 ms     5 ms      5 ms      15 ms
   *
   * 1 gives the wrong answer: ruby bolts would keep dealing their full-hp damage until the monster dies,
   * and Vardorvis would never lose defence.
   *
   * 2 is the most readable: just build the distribution and return it. But comparison graphs need a kill
   * time for every point, so the wait adds up. Araxxor's graph by monster hp took 92,700 ms that way,
   * 15,700 ms with this code and 4,300 ms with option 4.
   *
   * 4 is min(hp / 5, 100) for each bolt that procs. That sum is cheap; the slow part is rebuilding
   * everything around it (accuracy, max hit, monster-specific damage changes). Skipping the rebuild gave
   * different results from the full calculation for 10 of the 262 monster setups tried, such as the
   * baboon mages and Judge of Yama, so those would need exceptions. Vardorvis and the keris partisan of
   * the sun would still need the saved distributions, since they don't depend on ruby damage.
   *
   * (Measured on one desktop PC in December 2026, so compare the rows rather than the exact times.)
   */
  private getDistributionAtHp(hp: number): AttackDistribution {
    if (!this.distIsCurrentHpDependent(this.player, this.monster)) {
      return this.getDistribution();
    }

    const monsterAtHp = this.getMonsterAtHp(hp);
    const hpEffects = this.describeHpEffects(monsterAtHp);
    if (hpEffects === this.describeHpEffects(this.monster)) {
      return this.getDistribution();
    }

    const savedDist = this.distributionsAtLowerHp.get(hpEffects);
    if (savedDist) {
      return savedDist;
    }

    const newDist = this.noInitSubCalc(this.player, monsterAtHp, { detailedOutput: false }).getDistribution();
    this.distributionsAtLowerHp.set(hpEffects, newDist);
    return newDist;
  }

  /**
   * Describes everything about the monster's current hp that affects the hit distribution.
   * If two hp values give the same description, their hit distributions are identical.
   *
   * IMPORTANT: any new effect that depends on the monster's current hp must be added here,
   * otherwise {@link getDistributionAtHp} reuses the wrong distribution.
   */
  private describeHpEffects(monster: Monster): string {
    const hp = monster.inputs.monsterCurrentHp;
    if (this.opts.usingSpecialAttack) {
      // some special attacks depend on the exact hp (e.g. sunspear), so treat every hp value as different
      return `special attack at ${hp} hp`;
    }

    // Vardorvis loses defence as his hp drops
    const defence = monster.skills.def;

    // ruby bolts deal a percentage of current hp
    const rubyDamage = this.wearing(['Ruby bolts (e)', 'Ruby dragon bolts (e)'])
      ? rubyBoltDamage(monster, this.wearing('Zaryte crossbow'))
      : 0;

    // the keris is more accurate below 25% hp
    const kerisBoost = this.wearing('Keris partisan of the sun') && hp < Math.trunc(monster.skills.hp / 4);

    return `${defence} defence, ${rubyDamage} ruby bolt damage, keris boost: ${kerisBoost}`;
  }

  /**
   * Returns the monster as it would be with the given amount of hp left.
   * This starts from the scaled monster, not {@link baseMonster}, so that raid scaling, phases and
   * defence reductions are kept.
   */
  private getMonsterAtHp(hp: number): Monster {
    // only vardorvis has stats that change with hp, for anything else this just sets the hp
    const withHp = (monsterCurrentHp: number) => scaleMonsterHpOnly({
      ...this.monster,
      inputs: { ...this.monster.inputs, monsterCurrentHp },
    });
    const monsterAtHp = withHp(hp);

    // Vardorvis loses defence as his hp drops. Subtract that loss from the defence he has now, rather
    // than using his normal defence for the new hp, because the comparison graph's defence axis
    // may have set it to something else. No other monster loses any.
    const normalDefenceNow = withHp(this.monster.inputs.monsterCurrentHp).skills.def;
    const defenceLost = normalDefenceNow - monsterAtHp.skills.def;
    return {
      ...monsterAtHp,
      skills: {
        ...monsterAtHp.skills,
        def: Math.max(0, this.monster.skills.def - defenceLost),
      },
    };
  }

  // a computational shortcut for internal class use only
  private noInitSubCalc(p: Player, m: Monster, opts: Partial<InternalOpts> = {}): PlayerVsNPCCalc {
    const subCalc = new PlayerVsNPCCalc(p, m, <InternalOpts>{ ...this.opts, ...opts, noInit: true });
    subCalc.baseMonster = this.baseMonster;
    subCalc.allEquippedItems = this.allEquippedItems;

    return subCalc;
  }

  /**
   * @param weaponDemonbane as a percent out of 100
   */
  demonbaneFactor(weaponDemonbane: number): Factor {
    const vulnerability = this.monster.inputs.demonbaneVulnerability ?? 100;
    const percent = this.trackFactor(DetailKey.PLAYER_DEMONBANE_FACTOR, weaponDemonbane, [vulnerability, 100]);
    return [percent, 100];
  }

  public distIsCurrentHpDependent(loadout: Player, monster: Monster): boolean {
    if (monster.name === 'Vardorvis') {
      return true;
    }
    if (this.player.style.type === 'ranged'
      && loadout.equipment.weapon?.category === EquipmentCategory.CROSSBOW
      && this.wearing(['Ruby bolts (e)', 'Ruby dragon bolts (e)'])) {
      return true;
    }
    if (this.wearing('Keris partisan of the sun') && TOMBS_OF_AMASCUT_MONSTER_IDS.includes(monster.id)) {
      return true;
    }

    return false;
  }

  private static tbowScaling = (current: number, magic: number, accuracyMode: boolean): number => {
    const factor = accuracyMode ? 10 : 14;
    const base = accuracyMode ? 140 : 250;
    const clamp = accuracyMode ? 140 : 250;

    const t2 = Math.trunc((3 * magic - factor) / 100);
    const t3 = Math.trunc((Math.trunc(3 * magic / 10) - (10 * factor)) ** 2 / 100);
    const bonus = Math.max(0, Math.min(clamp, base + t2 - t3));
    return Math.trunc(current * bonus / 100);
  };

  getSpecCost(): number | undefined {
    const weaponName = this.player.equipment.weapon?.name;
    if (!weaponName) {
      return undefined;
    }

    return WEAPON_SPEC_COSTS[weaponName];
  }

  isSpecSupported(): FeatureStatus {
    const weaponName = this.player.equipment.weapon?.name;
    if (!weaponName) {
      return FeatureStatus.NOT_APPLICABLE;
    }

    if (this.wearing('Dual macuahuitl') && !this.isWearingBloodMoonSet()) {
      return FeatureStatus.NOT_APPLICABLE;
    }
    if (this.wearing('Soulreaper axe')) {
      return this.player.buffs.soulreaperStacks === 0
        ? FeatureStatus.NOT_APPLICABLE
        : FeatureStatus.IMPLEMENTED;
    }
    if (this.wearing('Brine sabre')) {
      return UNDERWATER_MONSTERS.includes(this.monster.id)
        ? FeatureStatus.IMPLEMENTED
        : FeatureStatus.NOT_APPLICABLE;
    }

    if (PARTIALLY_IMPLEMENTED_SPECS.includes(weaponName)) {
      return FeatureStatus.PARTIALLY_IMPLEMENTED;
    }

    if (this.getSpecCost() !== undefined) {
      return FeatureStatus.IMPLEMENTED;
    }

    if (UNIMPLEMENTED_SPECS.includes(weaponName)) {
      return FeatureStatus.UNIMPLEMENTED;
    }

    return FeatureStatus.NOT_APPLICABLE;
  }

  getSpecCalc(): PlayerVsNPCCalc | null {
    switch (this.isSpecSupported()) {
      case FeatureStatus.IMPLEMENTED:
      case FeatureStatus.PARTIALLY_IMPLEMENTED:
        return new PlayerVsNPCCalc(this.player, this.baseMonster, {
          ...this.opts,
          loadoutName: `${this.opts.loadoutName}/spec`,
          usingSpecialAttack: true,
        });

      default:
        return null;
    }
  }

  private applyP2WardensDamageModifier([, max]: MinMax): MinMax {
    // 1/3 of enemy defence is removed from accuracy
    const reducedNpcDefence = Math.trunc(this.getNPCDefenceRoll() / 3);
    const accuracyDelta = this.track(
      DetailKey.WARDENS_ACCURACY_DELTA,
      Math.max(this.getMaxAttackRoll() - reducedNpcDefence, 0),
    );

    // remaining accuracy provides a % dmg modifier from 15% - 40% based on lerp from 0 to 42k MAR
    const modifier = this.track(
      DetailKey.WARDENS_DMG_MODIFIER,
      Math.max(Math.min(iLerp(15, 40, 0, 42_000, accuracyDelta), 40), 15),
    );

    const maxPctRange = 20;
    return [
      // these apply the % separately
      // in effect, we're dealing between [15-35, 40-60]% of normal damage
      this.track(DetailKey.MIN_HIT_WARDENS, Math.trunc(max * modifier / 100)),
      this.track(DetailKey.MAX_HIT_WARDENS, Math.trunc(max * (modifier + maxPctRange) / 100)),
    ];
  }

  private isSunspearFinisher(): boolean {
    const [, max] = this.getMinAndMax();
    return this.wearing('Sunspear')
      && this.opts.usingSpecialAttack
      && this.monster.inputs.monsterCurrentHp <= (Math.trunc(max * 7 / 10) + 1);
  }

  private getGlyphicAttenuationFactor(): Factor {
    const prayerBonus = this.player.bonuses.prayer;

    let bonus = Math.floor(0.85 * prayerBonus);

    if (prayerBonus >= 20) {
      bonus += 7;
    }
    if (prayerBonus >= 30) {
      bonus += 10;
    }
    if (prayerBonus >= 40) {
      bonus += 15;
    }
    if (prayerBonus >= 50) {
      bonus += 15;
    }

    return [100 + bonus, 100];
  }

  private getMonsterWeakness(): Monster['weakness'] {
    const spellement = this.getSpellement();
    const baseWeakness = this.monster.weakness;
    if (!spellement) {
      return null;
    }

    const usingRightSpell = baseWeakness?.element === spellement;
    const baseSeverity = (baseWeakness && usingRightSpell) ? baseWeakness.severity : 0;
    return { element: spellement, severity: baseSeverity };
  }

  private leaguesWaterHpBonus(): HitTransformer {
    const maxHp = this.player.skills.hp;
    const currentHp = this.player.skills.hp + this.player.boosts.hp;

    // intentionally not capping to maxHp here as it functions on overheal
    const damageBonusPct = Math.trunc(20 * currentHp / maxHp);
    return multiplyTransformer(100 + damageBonusPct, 100);
  }
}
