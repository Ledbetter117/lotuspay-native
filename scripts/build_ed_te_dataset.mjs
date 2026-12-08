import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ED_DATA_DIR = process.env.ED_DATA_DIR;
if (!ED_DATA_DIR) {
  console.error(
    'Set ED_DATA_DIR to the folder containing synthetic sample_01/05/13/17_clean.gold.json files to regenerate tests/te-stress/ed_2month_fixture.json.'
  );
  process.exit(1);
}
const OUT_DIR = join(process.cwd(), 'tests', 'te-stress');
mkdirSync(OUT_DIR, { recursive: true });

// Deterministic Mulberry32 PRNG so every finding/ticket is 100% reproducible
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261204);

// Steal 4 real synthetic ED shift calendars from ED-I simulation-1.0 (READ-ONLY!)
const sourceFiles = [
  'sample_01_clean.gold.json',
  'sample_05_clean.gold.json',
  'sample_13_clean.gold.json',
  'sample_17_clean.gold.json',
];

const cals = sourceFiles.map((f) => ({
  file: f,
  data: JSON.parse(readFileSync(join(ED_DATA_DIR, f), 'utf8')),
}));

// Three realistic market-variable hospitals: Rural IA, Metro City IA, Travel Nurse Contract CA
const jobs = [
  {
    id: 'hosp-rural',
    name: 'Prairie View Rural ED',
    employer: 'Prairie View Critical Access Hospital',
    employerGroupId: 'emp-prairie-rural',
    facility: 'Rural ED (10-bed CAH)',
    role: 'ED RN · Rural',
    employmentType: 'Part-Time',
    colorSwatchId: 'pond-jade',
    colorHex: '#0F766E',
    state: 'IA',
    rateHistory: [
      { effectiveDate: '2026-01-01', baseRate: '34.50', note: 'Rural IA base rate' },
      { effectiveDate: '2026-08-01', baseRate: '36.25', note: 'August rural retention step' },
    ],
    payPeriodCadence: 'biweekly',
    payPeriodAnchorDate: '2026-07-06',
    paydayOffsetDays: 5,
    workweekStartDay: 1,
    overtimePolicy: 'healthcare_8_80',
    breakWindowPolicy: 'midpoint',
    payRules: [
      {
        id: 'r-rural-eve',
        name: 'Evening differential',
        kind: 'time_window',
        ratePerHour: '2.25',
        windowStartMin: 15 * 60,
        windowEndMin: 23 * 60,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
        sourceNote: 'Rural CAH 15:00–23:00',
      },
      {
        id: 'r-rural-night',
        name: 'Night differential',
        kind: 'time_window',
        ratePerHour: '3.75',
        windowStartMin: 23 * 60,
        windowEndMin: 7 * 60,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
        sourceNote: 'Rural CAH 23:00–07:00',
      },
      {
        id: 'r-rural-wknd',
        name: 'Weekend differential',
        kind: 'time_window',
        ratePerHour: '2.00',
        daysOfWeek: [0, 6],
        windowStartMin: 0,
        windowEndMin: 1440,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
        sourceNote: 'Sat & Sun',
      },
      {
        id: 'r-rural-charge',
        name: 'Charge RN',
        kind: 'tag_hourly',
        tagKey: 'charge',
        ratePerHour: '1.75',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-rural-flip',
        name: 'Flip incentive (+$15/hr)',
        kind: 'tag_hourly',
        tagKey: 'flip',
        ratePerHour: '15.00',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-rural-hol',
        name: 'Holiday (1.5× base)',
        kind: 'holiday_date',
        holidayDates: ['2026-07-04'],
        multiplier: '1.5',
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  },
  {
    id: 'hosp-city',
    name: 'Metro Valley ED',
    employer: 'Central Iowa Medical Center',
    employerGroupId: 'emp-metro-city',
    facility: 'Level-1 Trauma ED',
    role: 'Trauma ED RN · City',
    employmentType: 'Full-Time',
    colorSwatchId: 'petal-rose',
    colorHex: '#C82D75',
    state: 'IA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRate: '44.75', note: 'Metro city ED rate' }],
    payPeriodCadence: 'weekly',
    payPeriodAnchorDate: '2026-07-05',
    paydayOffsetDays: 5,
    workweekStartDay: 0, // Sunday start!
    overtimePolicy: 'flsa_40',
    breakWindowPolicy: 'non_window_first',
    payRules: [
      {
        id: 'r-city-night',
        name: 'Night differential (majority)',
        kind: 'time_window',
        ratePerHour: '5.25',
        windowStartMin: 19 * 60,
        windowEndMin: 7 * 60,
        windowMode: 'majority_shift',
        stacking: 'stack',
        includeInRegularRate: true,
        sourceNote: '>=50% in 19:00–07:00 pays full shift',
      },
      {
        id: 'r-city-wknd',
        name: 'Weekend differential',
        kind: 'time_window',
        ratePerHour: '3.50',
        daysOfWeek: [0, 6],
        windowStartMin: 0,
        windowEndMin: 1440,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-city-charge',
        name: 'Charge RN',
        kind: 'tag_hourly',
        tagKey: 'charge',
        ratePerHour: '2.50',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-city-flip',
        name: 'Flip incentive (1.5× base)',
        kind: 'tag_multiplier',
        tagKey: 'flip',
        multiplier: '1.5',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-city-hol',
        name: 'Holiday (1.5× base)',
        kind: 'holiday_date',
        holidayDates: ['2026-07-04'],
        multiplier: '1.5',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      // Deliberately NO 'float' rule set -> tests honest missing-rule flagging when ED notes say "float OK"!
    ],
  },
  {
    id: 'hosp-travel',
    name: 'Pacific Crest Travel ED',
    employer: 'Apex Travel Nurse Staffing',
    employerGroupId: 'emp-travel-apex',
    facility: 'Travel ED Contract',
    role: 'Travel ED RN',
    employmentType: 'Travel Contract',
    colorSwatchId: 'lotus-orchid',
    colorHex: '#7C3AED',
    state: 'CA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRate: '78.50', note: 'Travel ED blended hourly' }],
    payPeriodCadence: 'semimonthly',
    payPeriodAnchorDate: '2026-07-01',
    paydayOffsetDays: 4,
    workweekStartDay: 1,
    overtimePolicy: 'california_daily',
    breakWindowPolicy: 'proportional',
    payRules: [
      {
        id: 'r-trav-night',
        name: 'Night differential',
        kind: 'time_window',
        ratePerHour: '6.00',
        windowStartMin: 19 * 60,
        windowEndMin: 7 * 60,
        windowMode: 'exact_overlap',
        stacking: 'replace_lower_in_group',
        exclusionGroup: 'night_or_flip',
        includeInRegularRate: true,
      },
      {
        id: 'r-trav-flip',
        name: 'Crisis Flip (+$22/hr)',
        kind: 'tag_hourly',
        tagKey: 'flip',
        ratePerHour: '22.00',
        stacking: 'replace_lower_in_group',
        exclusionGroup: 'night_or_flip',
        includeInRegularRate: true,
      },
      {
        id: 'r-trav-charge',
        name: 'Charge RN',
        kind: 'tag_hourly',
        tagKey: 'charge',
        ratePerHour: '3.00',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-trav-callback',
        name: 'Call-back flat bonus',
        kind: 'flat_shift',
        tagKey: 'callback',
        flatAmount: '150.00',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'r-trav-hol',
        name: 'Holiday (1.5× base)',
        kind: 'holiday_date',
        holidayDates: ['2026-07-04'],
        multiplier: '1.5',
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  },
];

const hospitalIds = jobs.map((j) => j.id);
const shifts = [];
let shiftSeq = 0;

function pickHospital() {
  return hospitalIds[Math.floor(rng() * hospitalIds.length)];
}

function buildShiftsFromCalendar(calObj, targetMonth, calendarTag, isPrimary) {
  const days = calObj.data.days;
  const dates = Object.keys(days).sort();
  for (const origDate of dates) {
    const entry = days[origDate];
    const dayStr = origDate.slice(8, 10);
    const date = `${targetMonth}-${dayStr}`;
    const status = entry.status;
    const note = entry.note || '';

    if (status === 'UNAVAILABLE') continue;
    // Secondary calendar only contributes ~25% extra pick-ups to create multi-employer busy weeks & occasional overlaps
    if (!isPrimary && rng() > 0.28) continue;
    // Primary AVAILABLE days convert to picked-up extra/Flip shifts ~45% of the time
    if (status === 'AVAILABLE' && rng() > 0.45) continue;

    const jobId = pickHospital();
    let startTime = '07:00';
    let endTime = '19:00';
    let unpaidBreakMinutes = 30;
    const tags = [];

    if (status === 'AM') {
      startTime = '07:00';
      endTime = note === 'early out' ? '15:30' : '19:00';
      unpaidBreakMinutes = note === 'early out' ? 30 : rng() < 0.35 ? 0 : 30;
    } else if (status === 'PM') {
      startTime = rng() < 0.5 ? '15:00' : '11:00';
      endTime = startTime === '15:00' ? '23:30' : '23:00';
      unpaidBreakMinutes = 30;
    } else if (status === 'NIGHT') {
      startTime = '19:00';
      endTime = rng() < 0.4 ? '07:30' : '07:00';
      unpaidBreakMinutes = rng() < 0.5 ? 0 : 30;
    } else if (status === 'AVAILABLE') {
      startTime = rng() < 0.65 ? '07:00' : '19:00';
      endTime = startTime === '07:00' ? '19:00' : '07:00';
      unpaidBreakMinutes = 30;
      tags.push({ tagKey: 'flip', label: 'Flip' });
    }

    if (note === 'charge only') {
      tags.push({ tagKey: 'charge', label: 'Charge', minutes: rng() < 0.5 ? 240 : undefined });
    }
    if (note === 'float OK') {
      // Intentionally creates an unset-rule tag on hosp-city / hosp-rural / hosp-travel to stress missing-rule behavior!
      tags.push({ tagKey: 'float', label: 'Float' });
    }
    if (jobId === 'hosp-travel' && note === 'back from PTO') {
      tags.push({ tagKey: 'callback', label: 'Call-back' });
    }

    // Last 7 days of August (2026-08-25..31) marked as 'scheduled' forecast; 2 random shifts cancelled
    let shiftStatus = 'worked';
    if (date >= '2026-08-25') {
      shiftStatus = 'scheduled';
    } else if (rng() < 0.04) {
      shiftStatus = 'cancelled';
    }

    shifts.push({
      id: `ed-${++shiftSeq}-${calendarTag}`,
      jobId,
      date,
      startTime,
      endTime,
      unpaidBreakMinutes,
      tags,
      status: shiftStatus,
      notes: `[${calObj.file} ${calObj.data.employee_id}] ${status}${note ? ' · ' + note : ''}`,
    });
  }
}

// Month 1 (July 2026): sample_01 (primary) + sample_05 (secondary multi-job pickups)
buildShiftsFromCalendar(cals[0], '2026-07', 'm1a', true);
buildShiftsFromCalendar(cals[1], '2026-07', 'm1b', false);

// Month 2 (August 2026): sample_13 (primary) + sample_17 (secondary multi-job pickups)
buildShiftsFromCalendar(cals[2], '2026-08', 'm2a', true);
buildShiftsFromCalendar(cals[3], '2026-08', 'm2b', false);

const appStateJson = {
  schemaVersion: 1,
  exportedAt: '2026-12-04T06:25:00.000Z',
  theme: 'lavender-lotus',
  defaultState: 'IA',
  isDemoData: false,
  jobs,
  shifts,
  paychecks: [],
  netProfile: {
    enabled: true,
    filingStatus: 'single',
    federalWithholdingBps: 1400,
    stateWithholdingBps: 380,
    includeFica: true,
    perJobDeductions: {
      'hosp-rural': { preTaxRetirementBps: 400, preTaxFixedPerPeriod: '45.00', postTaxFixedPerPeriod: '0.00' },
      'hosp-city': { preTaxRetirementBps: 600, preTaxFixedPerPeriod: '85.00', postTaxFixedPerPeriod: '12.50' },
      'hosp-travel': { preTaxRetirementBps: 0, preTaxFixedPerPeriod: '0.00', postTaxFixedPerPeriod: '0.00' },
    },
  },
};

const outPath = join(OUT_DIR, 'ed_2month_fixture.json');
writeFileSync(outPath, JSON.stringify(appStateJson, null, 2), 'utf8');

const counts = { total: shifts.length, worked: 0, scheduled: 0, cancelled: 0, byJob: {}, withFloat: 0, withFlip: 0, withCharge: 0 };
for (const s of shifts) {
  counts[s.status]++;
  counts.byJob[s.jobId] = (counts.byJob[s.jobId] || 0) + 1;
  if (s.tags.some((t) => t.tagKey === 'float')) counts.withFloat++;
  if (s.tags.some((t) => t.tagKey === 'flip')) counts.withFlip++;
  if (s.tags.some((t) => t.tagKey === 'charge')) counts.withCharge++;
}
console.log('Generated ED 2-month T&E stress fixture:', outPath);
console.log(JSON.stringify(counts, null, 2));
