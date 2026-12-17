import type { OvertimePolicy } from './types';

export const REFERENCE_STATE_TAX_YEAR = 2026;

export interface UsStateInfo {
  code: string;
  name: string;
  defaultOvertimePolicy: OvertimePolicy;
  /** Approximate reference state withholding rate in basis points for optional net estimates (REFERENCE_STATE_TAX_YEAR) */
  referenceStateTaxBps: number;
  overtimeNote: string;
  /** Explicit notice for states with statutory daily OT where LotusPay currently defaults to federal weekly flsa_40 */
  dailyOvertimeNotice?: string;
}

const FLSA_NOTE =
  'Follows federal FLSA overtime: 1.5× weighted regular rate over 40 hours/workweek (or optional hospital 8-and-80 rule under FLSA § 7(j)).';

export const DEFAULT_STATE_CODE = 'IA';

export const US_STATES: readonly UsStateInfo[] = [
  {
    code: 'IA',
    name: 'Iowa',
    defaultOvertimePolicy: 'flsa_40',
    referenceStateTaxBps: 380,
    overtimeNote:
      'Iowa follows federal FLSA (>40h/week or hospital 8-and-80 rule; no state daily OT mandate). Iowa Code § 91A.6 entitles you to an itemized pay statement showing hours, wages earned, and all deductions.',
  },
  { code: 'AL', name: 'Alabama', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 450, overtimeNote: FLSA_NOTE },
  {
    code: 'AK',
    name: 'Alaska',
    defaultOvertimePolicy: 'flsa_40',
    referenceStateTaxBps: 0,
    overtimeNote: 'Alaska requires daily OT over 8h/day and weekly OT over 40h/week (unless covered by an exemption). No state income tax.',
    dailyOvertimeNotice:
      'Statutory daily-OT notice (AK): Alaska Statute § 23.10.060 includes daily overtime (>8h/day), but LotusPay currently defaults Alaska jobs to federal weekly FLSA (>40h/week). Verify daily overtime directly on your employer pay stub.',
  },
  { code: 'AZ', name: 'Arizona', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 250, overtimeNote: FLSA_NOTE },
  { code: 'AR', name: 'Arkansas', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 390, overtimeNote: FLSA_NOTE },
  {
    code: 'CA',
    name: 'California',
    defaultOvertimePolicy: 'california_daily',
    referenceStateTaxBps: 600,
    overtimeNote:
      'California daily OT: 1.5× over 8h/day (up to 12h), 2.0× over 12h/day, and 1.5× over 40h straight-time/week (7th consecutive day rules also apply).',
  },
  {
    code: 'CO',
    name: 'Colorado',
    defaultOvertimePolicy: 'flsa_40',
    referenceStateTaxBps: 440,
    overtimeNote: 'Colorado COMPS Order: 1.5× over 40h/week or over 12h/day (or 12 consecutive hours).',
    dailyOvertimeNotice:
      'Statutory daily-OT notice (CO): Colorado COMPS Order requires 1.5× over 12h/day or 12 consecutive hours, but LotusPay currently defaults Colorado jobs to federal weekly FLSA (>40h/week). Verify shifts exceeding 12 hours directly against your pay stub.',
  },
  { code: 'CT', name: 'Connecticut', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 500, overtimeNote: FLSA_NOTE },
  { code: 'DE', name: 'Delaware', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 520, overtimeNote: FLSA_NOTE },
  { code: 'DC', name: 'District of Columbia', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 650, overtimeNote: FLSA_NOTE },
  { code: 'FL', name: 'Florida', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
  { code: 'GA', name: 'Georgia', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 539, overtimeNote: FLSA_NOTE },
  { code: 'HI', name: 'Hawaii', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 650, overtimeNote: FLSA_NOTE },
  { code: 'ID', name: 'Idaho', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 570, overtimeNote: FLSA_NOTE },
  { code: 'IL', name: 'Illinois', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 495, overtimeNote: FLSA_NOTE },
  { code: 'IN', name: 'Indiana', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 300, overtimeNote: FLSA_NOTE },
  { code: 'KS', name: 'Kansas', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 520, overtimeNote: FLSA_NOTE },
  { code: 'KY', name: 'Kentucky', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 400, overtimeNote: FLSA_NOTE },
  { code: 'LA', name: 'Louisiana', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 300, overtimeNote: FLSA_NOTE },
  { code: 'ME', name: 'Maine', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 580, overtimeNote: FLSA_NOTE },
  { code: 'MD', name: 'Maryland', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 475, overtimeNote: FLSA_NOTE },
  { code: 'MA', name: 'Massachusetts', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 500, overtimeNote: FLSA_NOTE },
  { code: 'MI', name: 'Michigan', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 425, overtimeNote: FLSA_NOTE },
  { code: 'MN', name: 'Minnesota', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 620, overtimeNote: FLSA_NOTE },
  { code: 'MS', name: 'Mississippi', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 440, overtimeNote: FLSA_NOTE },
  { code: 'MO', name: 'Missouri', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 470, overtimeNote: FLSA_NOTE },
  { code: 'MT', name: 'Montana', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 500, overtimeNote: FLSA_NOTE },
  { code: 'NE', name: 'Nebraska', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 520, overtimeNote: FLSA_NOTE },
  {
    code: 'NV',
    name: 'Nevada',
    defaultOvertimePolicy: 'flsa_40',
    referenceStateTaxBps: 0,
    overtimeNote: 'Nevada follows FLSA >40h/week (plus daily >8h OT for lower-wage tiers). No state income tax.',
    dailyOvertimeNotice:
      'Statutory daily-OT notice (NV): Nevada NRS § 608.018 includes daily overtime (>8h/24h) for employees below 1.5× state minimum wage, but LotusPay currently defaults Nevada jobs to federal weekly FLSA (>40h/week). Verify applicable daily OT on your pay stub.',
  },
  { code: 'NH', name: 'New Hampshire', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state wage income tax.` },
  { code: 'NJ', name: 'New Jersey', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 550, overtimeNote: FLSA_NOTE },
  { code: 'NM', name: 'New Mexico', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 490, overtimeNote: FLSA_NOTE },
  { code: 'NY', name: 'New York', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 585, overtimeNote: FLSA_NOTE },
  { code: 'NC', name: 'North Carolina', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 425, overtimeNote: FLSA_NOTE },
  { code: 'ND', name: 'North Dakota', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 195, overtimeNote: FLSA_NOTE },
  { code: 'OH', name: 'Ohio', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 350, overtimeNote: FLSA_NOTE },
  { code: 'OK', name: 'Oklahoma', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 475, overtimeNote: FLSA_NOTE },
  { code: 'OR', name: 'Oregon', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 800, overtimeNote: FLSA_NOTE },
  { code: 'PA', name: 'Pennsylvania', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 307, overtimeNote: FLSA_NOTE },
  { code: 'RI', name: 'Rhode Island', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 475, overtimeNote: FLSA_NOTE },
  { code: 'SC', name: 'South Carolina', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 520, overtimeNote: FLSA_NOTE },
  { code: 'SD', name: 'South Dakota', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
  { code: 'TN', name: 'Tennessee', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
  { code: 'TX', name: 'Texas', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
  { code: 'UT', name: 'Utah', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 455, overtimeNote: FLSA_NOTE },
  { code: 'VT', name: 'Vermont', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 550, overtimeNote: FLSA_NOTE },
  { code: 'VA', name: 'Virginia', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 525, overtimeNote: FLSA_NOTE },
  { code: 'WA', name: 'Washington', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
  { code: 'WV', name: 'West Virginia', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 480, overtimeNote: FLSA_NOTE },
  { code: 'WI', name: 'Wisconsin', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 530, overtimeNote: FLSA_NOTE },
  { code: 'WY', name: 'Wyoming', defaultOvertimePolicy: 'flsa_40', referenceStateTaxBps: 0, overtimeNote: `${FLSA_NOTE} No state income tax.` },
];

export function getStateInfo(code: string): UsStateInfo {
  const upper = code.trim().toUpperCase();
  return US_STATES.find((s) => s.code === upper) ?? US_STATES[0]!;
}
