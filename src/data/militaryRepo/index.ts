import {COMMS_AGI_ISR_ITEMS} from './commsAgiIsr';
import {FLIGHT_AND_MAINT_ITEMS} from './flightAndMaint';
import {LOGISTICS_AND_INTEROP_ITEMS, OFFLINE_MILITARY_SCRIPTS} from './logisticsAndScripts';
import type {MilitaryRepoItem} from './types';

export {
  getSpecialtyInfo,
  MILITARY_SPECIALTIES,
  type BilingualDialogueScript,
  type DialogueScriptTurn,
  type LocalizedRepoVariant,
  type MilitaryRepoItem,
  type MilitaryRepoKind,
  type MilitarySpecialty,
  type MilitarySpecialtyInfo,
  type OfflineMilitaryEntry,
  type OfflineMilitaryScript,
} from './types';

export {OFFLINE_MILITARY_SCRIPTS};

export const ALL_MILITARY_REPO_ITEMS: MilitaryRepoItem[] = [
  ...FLIGHT_AND_MAINT_ITEMS,
  ...COMMS_AGI_ISR_ITEMS,
  ...LOGISTICS_AND_INTEROP_ITEMS,
];
