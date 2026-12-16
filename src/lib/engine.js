'use strict';

/**
 * PermitShield deterministic rules engine.
 *
 * Pure JavaScript, no Forge imports, no I/O, no randomness. The same inputs
 * always produce the same verdict, score and human-readable reasons, so every
 * decision can be explained to a permit approver and reproduced in tests.
 *
 * Permit shape (all times ISO 8601 strings):
 * {
 *   id, title, type, equipmentId, area?,
 *   requester, approver,
 *   start, end,                       // or startsAt / endsAt
 *   status,                           // active|approved|pending|draft|completed|cancelled
 *   isolations: [isolationPointId | energyType, ...],
 *   gasTest: true | { done, testedAt, o2, lel, h2s },
 *   fireWatch: true | 'Name of fire watch'
 * }
 *
 * Equipment shape:
 * {
 *   id, name, type, area, energized?,
 *   energyTypes: ['electrical', ...],
 *   isolationPoints: [{ id, label, energyType }]
 * }
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PERMIT_TYPES = [
  { id: 'hot-work', label: 'Hot Work', description: 'Welding, cutting, grinding or any ignition source.' },
  { id: 'cold-work', label: 'Cold Work', description: 'Mechanical work without ignition sources.' },
  { id: 'confined-space-entry', label: 'Confined Space Entry', description: 'Entry into a vessel, tank or other confined space.' },
  { id: 'electrical-work', label: 'Electrical Work', description: 'Work on or near electrical equipment.' },
  { id: 'fuel-transfer', label: 'Fuel Transfer', description: 'Pumping or transferring fuel / flammable liquid.' },
  { id: 'lifting-operation', label: 'Lifting Operation', description: 'Crane or hoist lift, including loads over equipment.' },
  { id: 'line-break', label: 'Line Break', description: 'Opening a pipe, flange or vessel connection.' },
  { id: 'working-at-height', label: 'Working at Height', description: 'Work where a fall could cause injury.' },
  { id: 'excavation', label: 'Excavation', description: 'Digging where buried services may be present.' },
  { id: 'pressure-test', label: 'Pressure Test', description: 'Hydrostatic or pneumatic pressure testing.' },
];

const ENERGY_TYPES = [
  { id: 'electrical', label: 'Electrical', description: 'Mains, MCC feeders, stored charge.' },
  { id: 'mechanical', label: 'Mechanical', description: 'Rotating shafts, springs, moving parts.' },
  { id: 'pressure', label: 'Pressure', description: 'Pressurised liquid or gas in lines and vessels.' },
  { id: 'thermal', label: 'Thermal', description: 'Hot surfaces, steam, hot process fluid.' },
  { id: 'chemical', label: 'Chemical', description: 'Hazardous or flammable process chemicals.' },
  { id: 'gravity', label: 'Gravity', description: 'Suspended loads, elevated liquid, falling objects.' },
];

const PERMIT_TYPE_IDS = PERMIT_TYPES.map((t) => t.id);
const ENERGY_TYPE_IDS = ENERGY_TYPES.map((t) => t.id);

/**
 * Simultaneous-operations (SIMOPS) incompatibility matrix.
 * Pairs are unordered. Two permits of these types must never overlap in time
 * on the same equipment or in the same area.
 */
const INCOMPATIBLE_PAIRS = [
  ['hot-work', 'fuel-transfer'],
  ['hot-work', 'confined-space-entry'],
  ['hot-work', 'line-break'],
  ['hot-work', 'pressure-test'],
  ['confined-space-entry', 'fuel-transfer'],
  ['confined-space-entry', 'line-break'],
  ['confined-space-entry', 'pressure-test'],
  ['confined-space-entry', 'lifting-operation'],
  ['fuel-transfer', 'line-break'],
  ['fuel-transfer', 'excavation'],
  ['line-break', 'excavation'],
  ['line-break', 'pressure-test'],
  ['electrical-work', 'fuel-transfer'],
  ['lifting-operation', 'working-at-height'],
  ['lifting-operation', 'hot-work'],
];

/**
 * Which of an equipment item's energy types must be isolated before each
 * permit type may start. 'all' means every energy type present on the
 * equipment. Fuel transfer intentionally requires none: the line must stay
 * live to transfer, which is exactly why hot work near it is blocked instead.
 */
const ISOLATION_REQUIREMENTS = {
  'hot-work': 'all',
  'cold-work': 'all',
  'confined-space-entry': 'all',
  'electrical-work': ['electrical', 'mechanical'],
  'fuel-transfer': [],
  'lifting-operation': ['mechanical'],
  'line-break': ['pressure', 'chemical', 'thermal'],
  'working-at-height': ['electrical', 'mechanical'],
  excavation: ['electrical', 'chemical', 'pressure'],
  'pressure-test': ['chemical'],
};

const MAX_SHIFT_HOURS = 12; // fatigue threshold
const GAS_TEST_MAX_AGE_MINUTES = 120; // gas test must be fresh at window start
const SAFE_WINDOW_BUFFER_MINUTES = 30; // handover / gas-free buffer after a conflict
const SAFE_WINDOW_HORIZON_DAYS = 14;

// ---------------------------------------------------------------------------
// Seed plant
// ---------------------------------------------------------------------------

const EQUIPMENT = [
  {
    id: 'P-101',
    name: 'Centrifugal Transfer Pump P-101',
    type: 'pump',
    area: 'Pump Bay A',
    energized: true,
    energyTypes: ['electrical', 'mechanical', 'pressure', 'chemical'],
    isolationPoints: [
      { id: 'P-101-ISO-ELEC', label: 'MCC breaker B-14 locked open', energyType: 'electrical' },
      { id: 'P-101-ISO-MECH', label: 'Coupling guard removed, shaft locked', energyType: 'mechanical' },
      { id: 'P-101-ISO-PRES', label: 'Suction & discharge valves closed and locked', energyType: 'pressure' },
      { id: 'P-101-ISO-CHEM', label: 'Casing drained, flushed and vented', energyType: 'chemical' },
    ],
  },
  {
    id: 'E-201',
    name: 'MCC Electrical Panel E-201',
    type: 'electrical-panel',
    area: 'Electrical Room',
    energized: true,
    energyTypes: ['electrical', 'thermal'],
    isolationPoints: [
      { id: 'E-201-ISO-ELEC', label: 'Main incomer breaker locked open, earth applied', energyType: 'electrical' },
      { id: 'E-201-ISO-THERM', label: 'Panel cooled below 40°C, verified by IR', energyType: 'thermal' },
    ],
  },
  {
    id: 'F-301',
    name: 'Fuel Transfer Line F-301',
    type: 'pipeline',
    area: 'Tank Farm',
    energized: false,
    energyTypes: ['pressure', 'chemical', 'gravity'],
    isolationPoints: [
      { id: 'F-301-ISO-PRES', label: 'Block valves XV-301A/B closed and locked', energyType: 'pressure' },
      { id: 'F-301-ISO-CHEM', label: 'Line drained to closed drain, nitrogen purged', energyType: 'chemical' },
      { id: 'F-301-ISO-GRAV', label: 'Tank outlet isolated, line spaded', energyType: 'gravity' },
    ],
  },
  {
    id: 'V-401',
    name: 'Separator Vessel V-401',
    type: 'vessel',
    area: 'Process Area',
    energized: true,
    energyTypes: ['electrical', 'mechanical', 'pressure', 'thermal', 'chemical'],
    isolationPoints: [
      { id: 'V-401-ISO-ELEC', label: 'Agitator motor breaker locked open', energyType: 'electrical' },
      { id: 'V-401-ISO-MECH', label: 'Agitator shaft locked and tagged', energyType: 'mechanical' },
      { id: 'V-401-ISO-PRES', label: 'Inlet/outlet spaded, vessel vented to atmosphere', energyType: 'pressure' },
      { id: 'V-401-ISO-THERM', label: 'Cooled below 40°C, verified', energyType: 'thermal' },
      { id: 'V-401-ISO-CHEM', label: 'Drained, washed and gas-freed', energyType: 'chemical' },
    ],
  },
  {
    id: 'C-501',
    name: 'Instrument Air Compressor C-501',
    type: 'compressor',
    area: 'Pump Bay A',
    energized: true,
    energyTypes: ['electrical', 'mechanical', 'pressure', 'thermal'],
    isolationPoints: [
      { id: 'C-501-ISO-ELEC', label: 'Starter breaker locked open', energyType: 'electrical' },
      { id: 'C-501-ISO-MECH', label: 'Flywheel locked', energyType: 'mechanical' },
      { id: 'C-501-ISO-PRES', label: 'Receiver vented to 0 barg', energyType: 'pressure' },
      { id: 'C-501-ISO-THERM', label: 'Cooled below 40°C, verified', energyType: 'thermal' },
    ],
  },
  {
    id: 'HX-601',
    name: 'Heat Exchanger HX-601',
    type: 'heat-exchanger',
    area: 'Process Area',
    energized: false,
    energyTypes: ['pressure', 'thermal', 'chemical'],
    isolationPoints: [
      { id: 'HX-601-ISO-PRES', label: 'Tube and shell side spaded, vented', energyType: 'pressure' },
      { id: 'HX-601-ISO-THERM', label: 'Cooled below 40°C, verified', energyType: 'thermal' },
      { id: 'HX-601-ISO-CHEM', label: 'Drained and flushed', energyType: 'chemical' },
    ],
  },
  {
    id: 'CR-701',
    name: 'Overhead Crane CR-701',
    type: 'crane',
    area: 'Pump Bay A',
    energized: true,
    energyTypes: ['electrical', 'mechanical', 'gravity'],
    isolationPoints: [
      { id: 'CR-701-ISO-ELEC', label: 'Crane isolator locked open', energyType: 'electrical' },
      { id: 'CR-701-ISO-MECH', label: 'Hoist brake set, hook parked', energyType: 'mechanical' },
      { id: 'CR-701-ISO-GRAV', label: 'No suspended load, load landed and secured', energyType: 'gravity' },
    ],
  },
  {
    id: 'T-801',
    name: 'Diesel Storage Tank T-801',
    type: 'tank',
    area: 'Tank Farm',
    energized: false,
    energyTypes: ['pressure', 'chemical', 'gravity'],
    isolationPoints: [
      { id: 'T-801-ISO-PRES', label: 'Vent verified clear, tank at atmospheric pressure', energyType: 'pressure' },
      { id: 'T-801-ISO-CHEM', label: 'Tank drained and gas-freed', energyType: 'chemical' },
      { id: 'T-801-ISO-GRAV', label: 'Outlet valve closed, locked and spaded', energyType: 'gravity' },
    ],
  },
];

/**
 * Realistic seed plant. Times are generated relative to `now` so the demo
 * scenario is always live: a fuel transfer is running on P-101 right now,
 * and a pending hot-work request wants to weld on the same pump in an hour,
 * with no isolations and no fire watch. The engine must block it.
 */
function seedPlant(nowInput) {
  const now = toDate(nowInput) || new Date();
  const at = (hoursFromNow) => new Date(now.getTime() + hoursFromNow * 3600 * 1000).toISOString();

  const equipment = EQUIPMENT.map((e) => ({
    ...e,
    energyTypes: [...e.energyTypes],
    isolationPoints: e.isolationPoints.map((p) => ({ ...p })),
  }));

  const permits = [
    {
      id: 'PTW-1001',
      title: 'Diesel transfer via P-101 to day tank',
      type: 'fuel-transfer',
      equipmentId: 'P-101',
      requester: 'Ahmad Rahman',
      approver: 'Sari Wijaya',
      start: at(-1),
      end: at(3),
      status: 'active',
      isolations: [],
      gasTest: null,
      fireWatch: false,
      description: 'Transfer 20 m³ diesel from T-801 to the day tank using P-101.',
    },
    {
      id: 'PTW-1002',
      title: 'Weld repair on P-101 discharge flange',
      type: 'hot-work',
      equipmentId: 'P-101',
      requester: 'Budi Santoso',
      approver: 'Sari Wijaya',
      start: at(1),
      end: at(5),
      status: 'pending',
      isolations: [],
      gasTest: null,
      fireWatch: false,
      description: 'Grind out crack and re-weld discharge flange on P-101.',
    },
    {
      id: 'PTW-1003',
      title: 'C-501 air filter replacement',
      type: 'cold-work',
      equipmentId: 'C-501',
      requester: 'Dewi Lestari',
      approver: 'Sari Wijaya',
      start: at(-0.5),
      end: at(2),
      status: 'active',
      isolations: ['C-501-ISO-ELEC', 'C-501-ISO-MECH', 'C-501-ISO-PRES', 'C-501-ISO-THERM'],
      gasTest: null,
      fireWatch: false,
      description: 'Replace intake filter elements on C-501.',
    },
    {
      id: 'PTW-1004',
      title: 'E-201 breaker inspection and thermography',
      type: 'electrical-work',
      equipmentId: 'E-201',
      requester: 'Eko Prasetyo',
      approver: 'Sari Wijaya',
      start: at(5),
      end: at(9),
      status: 'approved',
      isolations: ['E-201-ISO-ELEC'],
      gasTest: null,
      fireWatch: false,
      description: 'Inspect MCC breakers B-10 to B-18 with panel isolated.',
    },
    {
      id: 'PTW-1005',
      title: 'V-401 internal inspection',
      type: 'confined-space-entry',
      equipmentId: 'V-401',
      requester: 'Fitri Rahmawati',
      approver: 'Sari Wijaya',
      start: at(26),
      end: at(30),
      status: 'approved',
      isolations: ['V-401-ISO-ELEC', 'V-401-ISO-MECH', 'V-401-ISO-PRES', 'V-401-ISO-THERM', 'V-401-ISO-CHEM'],
      gasTest: { done: true, testedAt: at(25.5), o2: 20.9, lel: 0, h2s: 0 },
      fireWatch: false,
      description: 'Enter V-401 to inspect demister pad and level bridles.',
    },
    {
      id: 'PTW-1006',
      title: 'Lift replacement motor onto P-101 plinth',
      type: 'lifting-operation',
      equipmentId: 'CR-701',
      requester: 'Gilang Ramadhan',
      approver: 'Sari Wijaya',
      start: at(50),
      end: at(52),
      status: 'approved',
      isolations: ['CR-701-ISO-MECH'],
      gasTest: null,
      fireWatch: false,
      description: 'Crane lift of spare motor (1.2 t) using CR-701.',
    },
    {
      id: 'PTW-1007',
      title: 'HX-601 tube bundle hydrotest',
      type: 'pressure-test',
      equipmentId: 'HX-601',
      requester: 'Hendra Gunawan',
      approver: 'Sari Wijaya',
      start: at(-30),
      end: at(-26),
      status: 'completed',
      isolations: ['HX-601-ISO-CHEM'],
      gasTest: null,
      fireWatch: false,
      description: 'Hydrostatic test at 1.5x design pressure. Completed without leaks.',
    },
  ];

  return { equipment, permits };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toDate(value) {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function permitWindow(permit) {
  return {
    start: toDate(permit.start != null ? permit.start : permit.startsAt),
    end: toDate(permit.end != null ? permit.end : permit.endsAt),
  };
}

/** Half-open [start, end) overlap: back-to-back permits do not conflict. */
function windowsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function statusOf(permit) {
  return String(permit.status || 'approved').toLowerCase();
}

/** Confirmed permits (active/approved, or no status given) hard-block others. */
function isConfirmed(permit) {
  const s = statusOf(permit);
  return s === 'active' || s === 'approved';
}

function isInactive(permit) {
  const s = statusOf(permit);
  return s === 'completed' || s === 'cancelled' || s === 'canceled' || s === 'rejected' || s === 'expired';
}

function equipmentIndex(equipment) {
  const list = equipment == null ? EQUIPMENT : Array.isArray(equipment) ? equipment : Object.values(equipment);
  const map = new Map();
  for (const item of list) {
    if (item && item.id) map.set(item.id, item);
  }
  return map;
}

function areaOf(permit, equipById) {
  if (permit.area) return permit.area;
  const equip = equipById.get(permit.equipmentId);
  return equip ? equip.area : null;
}

function typeLabel(typeId) {
  const found = PERMIT_TYPES.find((t) => t.id === typeId);
  return found ? found.label : String(typeId || 'unknown');
}

function areIncompatible(typeA, typeB) {
  if (!typeA || !typeB || typeA === typeB) return false;
  return INCOMPATIBLE_PAIRS.some(
    ([a, b]) => (a === typeA && b === typeB) || (a === typeB && b === typeA)
  );
}

/** Energy types actually isolated by a permit, via point ids or type names. */
function isolatedEnergyTypes(permit, equip) {
  const covered = new Set();
  const points = new Map(((equip && equip.isolationPoints) || []).map((p) => [p.id, p]));
  for (const entry of permit.isolations || []) {
    const id = typeof entry === 'string' ? entry : entry && (entry.id || entry.energyType);
    if (!id) continue;
    if (ENERGY_TYPE_IDS.includes(id)) covered.add(id);
    else if (points.has(id)) covered.add(points.get(id).energyType);
    else if (entry && entry.energyType) covered.add(entry.energyType);
  }
  return covered;
}

function fmtTime(date) {
  return date ? date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown time';
}

// ---------------------------------------------------------------------------
// Core check
// ---------------------------------------------------------------------------

/**
 * Check one permit against the existing permit register.
 *
 * @param {object} permit candidate permit
 * @param {object[]} existingPermits permits already in the system
 * @param {object[]|object} [equipment] equipment register (defaults to seed)
 * @param {object} [options] { now } override for deterministic testing
 * @returns {{verdict:'APPROVED'|'BLOCKED'|'WARNING', score:number,
 *            reasons:Array<{code:string,severity:'critical'|'warning',message:string}>,
 *            conflicts:string[]}}
 */
function checkPermit(permit, existingPermits, equipment, options) {
  const reasons = [];
  const conflicts = new Set();
  const now = (options && toDate(options.now)) || new Date();
  const equipById = equipmentIndex(equipment);
  const equip = equipById.get(permit.equipmentId) || null;
  const { start, end } = permitWindow(permit);
  const block = (code, message) => reasons.push({ code, severity: 'critical', message });
  const warn = (code, message) => reasons.push({ code, severity: 'warning', message });

  // --- Window validity -----------------------------------------------------
  if (!start || !end || end <= start) {
    block('INVALID_WINDOW', `Permit ${permit.id || ''} has an invalid time window: end must be after start (got ${fmtTime(start)} to ${fmtTime(end)}).`);
  } else {
    if (end <= now && !isInactive(permit)) {
      block('EXPIRED_WINDOW', `Permit window already ended at ${fmtTime(end)}; an expired permit cannot authorise work. Raise a new permit for a future window.`);
    }
    const hours = (end - start) / 3600000;
    if (hours > MAX_SHIFT_HOURS) {
      warn('LONG_DURATION', `Permit runs ${hours.toFixed(1)} hours, longer than a ${MAX_SHIFT_HOURS}-hour shift. Fatigue risk: split the work or add a formal shift handover and revalidation.`);
    }
  }

  // --- Permit type / equipment ---------------------------------------------
  if (!PERMIT_TYPE_IDS.includes(permit.type)) {
    warn('UNKNOWN_PERMIT_TYPE', `Permit type "${permit.type}" is not a recognised PermitShield type, so simultaneous-operations rules cannot be fully applied.`);
  }
  if (permit.equipmentId && !equip) {
    block('UNKNOWN_EQUIPMENT', `Equipment "${permit.equipmentId}" is not in the equipment register, so its energy sources and isolation points cannot be verified.`);
  }

  // --- People ---------------------------------------------------------------
  const requester = String(permit.requester || '').trim().toLowerCase();
  const approver = String(permit.approver || '').trim().toLowerCase();
  if (requester && approver && requester === approver) {
    block('SELF_APPROVAL', `${permit.requester} is both requester and approver. A permit must be approved by someone other than the person who requested it.`);
  } else if (!approver) {
    warn('NO_APPROVER', 'No approver is named yet. The permit cannot start until an authorised approver signs it.');
  }

  // --- Isolation of energy sources ------------------------------------------
  const covered = isolatedEnergyTypes(permit, equip);
  if (equip) {
    const requirement = ISOLATION_REQUIREMENTS[permit.type];
    const required = requirement === 'all' || requirement === undefined
      ? equip.energyTypes || []
      : (equip.energyTypes || []).filter((e) => requirement.includes(e));
    for (const energy of required) {
      if (!covered.has(energy)) {
        const point = (equip.isolationPoints || []).find((p) => p.energyType === energy);
        block(
          'MISSING_ISOLATION',
          `${equip.id} has a live ${energy} energy source that is not isolated for this ${typeLabel(permit.type).toLowerCase()} permit.` +
            (point ? ` Required isolation: ${point.label} (${point.id}).` : ' No isolation point is registered for this energy type.')
        );
      }
    }
    if (permit.type === 'electrical-work' && equip.energized && !covered.has('electrical')) {
      block('ENERGIZED_ELECTRICAL_WORK', `${equip.id} is energised and no electrical isolation is recorded. Electrical work on live equipment is not permitted; isolate, lock out and prove dead first.`);
    }
  }

  // --- Type-specific controls ------------------------------------------------
  if (permit.type === 'confined-space-entry') {
    const gas = permit.gasTest;
    const done = gas === true || (gas && gas.done === true);
    if (!done) {
      block('MISSING_GAS_TEST', 'Confined space entry without a recorded gas test. Test oxygen, flammable gas (LEL) and H₂S before entry and record the readings.');
    } else if (gas && typeof gas === 'object') {
      const unsafe = [];
      if (typeof gas.o2 === 'number' && (gas.o2 < 19.5 || gas.o2 > 23.5)) unsafe.push(`oxygen ${gas.o2}% (safe 19.5–23.5%)`);
      if (typeof gas.lel === 'number' && gas.lel >= 10) unsafe.push(`flammable gas ${gas.lel}% LEL (limit <10%)`);
      if (typeof gas.h2s === 'number' && gas.h2s >= 10) unsafe.push(`H₂S ${gas.h2s} ppm (limit <10 ppm)`);
      if (unsafe.length > 0) {
        block('UNSAFE_ATMOSPHERE', `Gas test readings are outside safe limits: ${unsafe.join(', ')}. Do not enter; ventilate and re-test.`);
      }
      const testedAt = toDate(gas.testedAt || gas.at);
      if (testedAt && start && (start - testedAt) / 60000 > GAS_TEST_MAX_AGE_MINUTES) {
        warn('STALE_GAS_TEST', `Gas test was taken more than ${GAS_TEST_MAX_AGE_MINUTES} minutes before the entry window starts. Re-test immediately before entry.`);
      }
    }
  }

  if (permit.type === 'hot-work' && !permit.fireWatch) {
    block('MISSING_FIRE_WATCH', 'Hot work without a named fire watch. Assign a trained fire watch with an extinguisher for the work and for 30 minutes after it finishes.');
  }

  // --- Conflicts with existing permits ---------------------------------------
  const myArea = areaOf(permit, equipById);
  if (start && end && end > start) {
    for (const other of existingPermits || []) {
      if (!other || other.id === permit.id || isInactive(other)) continue;
      const ow = permitWindow(other);
      if (!ow.start || !ow.end || !windowsOverlap(start, end, ow.start, ow.end)) continue;

      const sameEquipment = other.equipmentId && other.equipmentId === permit.equipmentId;
      const otherArea = areaOf(other, equipById);
      const sameArea = Boolean(myArea && otherArea && myArea === otherArea);
      if (!sameEquipment && !sameArea) continue;

      const confirmed = isConfirmed(other);
      const incompatible = areIncompatible(permit.type, other.type);
      const overlapText = `${fmtTime(ow.start)} to ${fmtTime(ow.end)}`;

      if (sameEquipment) {
        conflicts.add(other.id);
        if (confirmed) {
          block('SAME_EQUIPMENT_OVERLAP', `${other.id} (${typeLabel(other.type)}: "${other.title || ''}") is already ${statusOf(other)} on ${permit.equipmentId} from ${overlapText}, overlapping this permit. Two jobs cannot hold the same equipment at once.`);
        } else {
          warn('PENDING_OVERLAP', `${other.id} (${typeLabel(other.type)}) is ${statusOf(other)} on ${permit.equipmentId} from ${overlapText} and overlaps this permit. Coordinate so only one is approved for that window.`);
        }
      }

      if (incompatible) {
        conflicts.add(other.id);
        const where = sameEquipment ? `on ${permit.equipmentId}` : `in ${myArea} (${other.equipmentId})`;
        const message = `${typeLabel(permit.type)} and ${typeLabel(other.type)} are incompatible simultaneous operations, but ${other.id} ("${other.title || ''}") runs ${where} from ${overlapText}. One of the two jobs must move.`;
        if (confirmed) block('INCOMPATIBLE_SIMOPS', message);
        else warn('INCOMPATIBLE_SIMOPS_PENDING', message + ' The conflicting permit is not yet approved, so resolve the clash before either is approved.');
      } else if (!sameEquipment && sameArea) {
        conflicts.add(other.id);
        warn('ADJACENT_EQUIPMENT_CONFLICT', `${other.id} (${typeLabel(other.type)} on ${other.equipmentId}) runs in the same area (${myArea}) from ${overlapText}. Adjacent work can interfere: brief both crews and confirm access, escape routes and dropped-object zones.`);
      }

      // Lifting over live equipment: a load must never pass over an area
      // where another confirmed job is under way.
      if (permit.type === 'lifting-operation' && confirmed && other.type !== 'cold-work') {
        conflicts.add(other.id);
        block('LIFTING_OVER_LIVE_EQUIPMENT', `Lifting operation overlaps ${other.id} (${typeLabel(other.type)} on ${other.equipmentId}, ${overlapText}) in ${myArea}. Loads must not be lifted over live equipment or working crews; clear the area or reschedule the lift.`);
      }
    }
  }

  // --- Verdict & risk score ---------------------------------------------------
  const critical = reasons.filter((r) => r.severity === 'critical').length;
  const warnings = reasons.length - critical;
  const score = Math.min(100, critical * 35 + warnings * 10);
  const verdict = critical > 0 ? 'BLOCKED' : warnings > 0 ? 'WARNING' : 'APPROVED';

  return { verdict, score, reasons, conflicts: [...conflicts] };
}

// ---------------------------------------------------------------------------
// Register-level queries
// ---------------------------------------------------------------------------

/** Every permit in the register that the engine would block, with its reasons. */
function listBlockedPermits(permits, equipment, options) {
  const blocked = [];
  for (const permit of permits || []) {
    if (isInactive(permit)) continue;
    const result = checkPermit(permit, permits, equipment, options);
    if (result.verdict === 'BLOCKED') {
      blocked.push({ permitId: permit.id, permit, ...result });
    }
  }
  return blocked;
}

/**
 * Status of one equipment item at a moment in time.
 * status: 'conflict' (two confirmed permits overlap on it now),
 *         'in-use' (a confirmed permit is running),
 *         'reserved' (a confirmed permit starts later),
 *         'available'.
 */
function getEquipmentStatus(equipmentId, permits, nowInput) {
  const now = toDate(nowInput) || new Date();
  const relevant = (permits || []).filter(
    (p) => p && p.equipmentId === equipmentId && !isInactive(p)
  );
  const active = [];
  const upcoming = [];
  for (const permit of relevant) {
    const { start, end } = permitWindow(permit);
    if (!start || !end) continue;
    if (start <= now && now < end) active.push(permit);
    else if (start > now) upcoming.push(permit);
  }
  const confirmedActive = active.filter(isConfirmed);
  upcoming.sort((a, b) => permitWindow(a).start - permitWindow(b).start);

  let status = 'available';
  if (confirmedActive.length > 1) status = 'conflict';
  else if (confirmedActive.length === 1) status = 'in-use';
  else if (upcoming.some(isConfirmed)) status = 'reserved';

  // Next moment the equipment frees up: walk forward through contiguous
  // confirmed permits that start before the current chain ends.
  let nextAvailableAt = null;
  if (confirmedActive.length > 0) {
    let chainEnd = Math.max(...confirmedActive.map((p) => permitWindow(p).end.getTime()));
    let extended = true;
    while (extended) {
      extended = false;
      for (const permit of relevant.filter(isConfirmed)) {
        const { start, end } = permitWindow(permit);
        if (start && end && start.getTime() <= chainEnd && end.getTime() > chainEnd) {
          chainEnd = end.getTime();
          extended = true;
        }
      }
    }
    nextAvailableAt = new Date(chainEnd).toISOString();
  }

  return {
    equipmentId,
    status,
    isAvailable: status === 'available' || status === 'reserved',
    activePermitIds: active.map((p) => p.id),
    upcomingPermitIds: upcoming.map((p) => p.id),
    nextAvailableAt,
    nextPermitAt: upcoming.length > 0 ? permitWindow(upcoming[0]).start.toISOString() : null,
  };
}

/**
 * Suggest the next window of the same duration with no time-based conflicts
 * (same-equipment overlap or incompatible SIMOPS in the same area). Other
 * blockers such as missing isolation are not time-fixable and are left for
 * checkPermit to report. A 30-minute handover buffer is added after the
 * conflicting permit ends.
 */
function suggestSafeWindow(permit, existingPermits, equipment) {
  const equipById = equipmentIndex(equipment);
  const { start, end } = permitWindow(permit);
  if (!start || !end || end <= start) return null;
  const durationMs = end - start;
  const myArea = areaOf(permit, equipById);
  const horizon = start.getTime() + SAFE_WINDOW_HORIZON_DAYS * 24 * 3600 * 1000;

  const blockers = (existingPermits || []).filter((other) => {
    if (!other || other.id === permit.id || isInactive(other) || !isConfirmed(other)) return false;
    const sameEquipment = other.equipmentId && other.equipmentId === permit.equipmentId;
    const otherArea = areaOf(other, equipById);
    const sameArea = Boolean(myArea && otherArea && myArea === otherArea);
    if (!sameEquipment && !sameArea) return false;
    return sameEquipment || areIncompatible(permit.type, other.type);
  });

  let candidateStart = start.getTime();
  const avoided = new Set();
  for (let i = 0; i < 200 && candidateStart <= horizon; i += 1) {
    const candidateEnd = candidateStart + durationMs;
    const hit = blockers.filter((other) => {
      const ow = permitWindow(other);
      return ow.start && ow.end && windowsOverlap(candidateStart, candidateEnd, ow.start.getTime(), ow.end.getTime());
    });
    if (hit.length === 0) {
      return {
        start: new Date(candidateStart).toISOString(),
        end: new Date(candidateEnd).toISOString(),
        shiftedByMinutes: Math.round((candidateStart - start.getTime()) / 60000),
        conflictsAvoided: [...avoided],
      };
    }
    for (const other of hit) avoided.add(other.id);
    candidateStart = Math.max(...hit.map((p) => permitWindow(p).end.getTime()))
      + SAFE_WINDOW_BUFFER_MINUTES * 60000;
  }
  return null;
}

export {
  EQUIPMENT,
  PERMIT_TYPES,
  ENERGY_TYPES,
  INCOMPATIBLE_PAIRS,
  ISOLATION_REQUIREMENTS,
  seedPlant,
  checkPermit,
  listBlockedPermits,
  getEquipmentStatus,
  suggestSafeWindow,
};

export default {
  EQUIPMENT,
  PERMIT_TYPES,
  ENERGY_TYPES,
  INCOMPATIBLE_PAIRS,
  ISOLATION_REQUIREMENTS,
  seedPlant,
  checkPermit,
  listBlockedPermits,
  getEquipmentStatus,
  suggestSafeWindow,
};
