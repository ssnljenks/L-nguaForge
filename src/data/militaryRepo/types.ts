import type {MilitaryDomain, TargetLanguage, VocabCategory} from '../../types';

export type MilitarySpecialty =
  | 'flight_ops'
  | 'maintenance'
  | 'radios_comms'
  | 'air_ground'
  | 'radar_isr'
  | 'logistics_it'
  | 'general_joint';

export type MilitaryRepoKind = 'term' | 'phrase' | 'radio_call';

export interface MilitarySpecialtyInfo {
  id: MilitarySpecialty;
  label: string;
  shortLabel: string;
  description: string;
}

export const MILITARY_SPECIALTIES: MilitarySpecialtyInfo[] = [
  {
    id: 'flight_ops',
    label: 'Flight Ops (Fixed & Rotary)',
    shortLabel: 'Flight Ops',
    description: 'Fixed-wing & rotary-wing flight procedures, ATC clearances, airspace, refueling, NVG & LZ ops.',
  },
  {
    id: 'maintenance',
    label: 'Aircraft Maintenance',
    shortLabel: 'Maintenance',
    description: 'Flight-line turnaround, hydraulics, avionics, propulsion, FOD, AGE, QA, parts & mission-capable status.',
  },
  {
    id: 'radios_comms',
    label: 'Radios & Tactical/Strategic Comms',
    shortLabel: 'Radios & Comms',
    description: 'Voice prowords, UHF/VHF/HF/SATCOM, COMSEC, Link-16, PACE plans, jamming & net discipline.',
  },
  {
    id: 'air_ground',
    label: 'Air-to-Ground Integration',
    shortLabel: 'Air-to-Ground',
    description: 'JTAC/TACP, CAS 9-line briefs, talk-ons, marking, airspace deconfliction, cleared hot & BDA.',
  },
  {
    id: 'radar_isr',
    label: 'Radars, EW & ISR Platforms',
    shortLabel: 'Radars & ISR',
    description: 'Radar/IFF/EW threats, UAS/RPA, EO/IR, FMV, SAR, SIGINT, PED & coalition ISR liaison relationships.',
  },
  {
    id: 'logistics_it',
    label: 'Airlift, Logistics, Servers & Interop',
    shortLabel: 'Logistics & IT',
    description: 'Loadmaster/airlift, PPR/overflight, supply/POL, deployable servers/mission networks & coalition LNO/ATO.',
  },
  {
    id: 'general_joint',
    label: 'Joint & Coalition Operations',
    shortLabel: 'Joint / Policy',
    description: 'Foundational defense, maritime, diplomacy, and joint operational vocabulary.',
  },
];

export interface LocalizedRepoVariant {
  term: string;
  alt?: string;
  note: string;
  example: string;
}

export interface MilitaryRepoItem {
  id: string;
  specialty: MilitarySpecialty;
  domain: MilitaryDomain;
  kind: MilitaryRepoKind;
  english: string;
  aliases?: string[];
  register: string;
  es: LocalizedRepoVariant;
  pt: LocalizedRepoVariant;
}

export interface OfflineMilitaryEntry {
  id: string;
  term: string;
  alt?: string;
  meaning: string;
  aliases: string[];
  register: string;
  note: string;
  example?: string;
  category: VocabCategory;
  domain: MilitaryDomain;
  specialty: MilitarySpecialty;
  kind: MilitaryRepoKind;
}

export interface DialogueScriptTurn {
  speaker: string;
  text: string;
  english: string;
}

export interface BilingualDialogueScript {
  id: string;
  specialty: MilitarySpecialty;
  domain: MilitaryDomain;
  title: string;
  context: string;
  keyTerms: {es: string[]; pt: string[]};
  turns: Record<TargetLanguage, DialogueScriptTurn[]>;
}

export interface OfflineMilitaryScript {
  id: string;
  specialty: MilitarySpecialty;
  domain: MilitaryDomain;
  title: string;
  context: string;
  keyTerms: string[];
  turns: DialogueScriptTurn[];
}

export function getSpecialtyInfo(specialty: MilitarySpecialty): MilitarySpecialtyInfo {
  return MILITARY_SPECIALTIES.find((s) => s.id === specialty) ?? MILITARY_SPECIALTIES[MILITARY_SPECIALTIES.length - 1];
}
