import React from 'react';
import { observer } from 'mobx-react-lite';
import NumberInput from '@/app/components/generic/NumberInput';
import MonsterSetting from '@/app/components/monster/settings/MonsterSetting';
import raidsIcon from '@/public/img/raids_icon.webp';
import { MonsterAttribute } from '@/enums/MonsterAttribute';
import { PARTY_SIZE_REQUIRED_MONSTER_IDS } from '@/lib/constants';
import { useMonster } from '@/state/MonsterStore';

/**
 * When party size changes, scale the party's sum of mining levels so the
 * average mining level is preserved (the default 99 for a solo party becomes
 * partySize * 99). Guardian HP depends on that average, so leaving the sum
 * untouched would silently lower their HP for larger parties.
 */
export const scalePartySumMiningLevel = (sum: number, fromSize: number, toSize: number): number => {
  if (fromSize <= 0 || toSize <= 0) return sum;
  return Math.min(9900, Math.max(1, Math.round((sum * toSize) / fromSize)));
};

const PartySizeSetting: React.FC = observer(() => {
  const monster = useMonster();

  if (!PARTY_SIZE_REQUIRED_MONSTER_IDS.includes(monster.id) && !monster.definition.attributes.includes(MonsterAttribute.XERICIAN)) {
    return null;
  }

  return (
    <MonsterSetting title="Party size" icon={raidsIcon}>
      <NumberInput
        value={monster.inputs.partySize}
        min={1}
        max={100}
        step={1}
        onChange={(partySize) => monster.updateInputs({
          partySize,
          partySumMiningLevel: scalePartySumMiningLevel(
            monster.inputs.partySumMiningLevel,
            monster.inputs.partySize,
            partySize,
          ),
        })}
        required
      />
    </MonsterSetting>
  );
});

export default PartySizeSetting;
