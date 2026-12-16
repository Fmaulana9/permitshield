import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EQUIPMENT,
  PERMIT_TYPES,
  ENERGY_TYPES,
  seedPlant,
  checkPermit,
  listBlockedPermits,
  getEquipmentStatus,
  suggestSafeWindow,
} from '../src/lib/engine.js';

// Fixed "now" so every test is deterministic.
const NOW = new Date('2026-12-20T00:00:00.000Z');
const at = (hours) => new Date(NOW.getTime() + hours * 3600 * 1000).toISOString();
const opts = { now: NOW };

function codes(result) {
  return result.reasons.map((r) => r.code);
}

/** A clean, fully-isolated hot-work permit on P-101 in a quiet window. */
function cleanHotWork(overrides = {}) {
  return {
    id: 'PTW-TEST',
    title: 'Weld repair on P-101 discharge flange',
    type: 'hot-work',
    equipmentId: 'P-101',
    requester: 'Budi Santoso',
    approver: 'Sari Wijaya',
    start: at(10),
    end: at(14),
    status: 'pending',
    isolations: ['P-101-ISO-ELEC', 'P-101-ISO-MECH', 'P-101-ISO-PRES', 'P-101-ISO-CHEM'],
    fireWatch: 'Dedi Kurniawan',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Constants & seed
// ---------------------------------------------------------------------------

test('constants cover the required permit and energy types', () => {
  const permitIds = PERMIT_TYPES.map((t) => t.id);
  for (const id of ['hot-work', 'confined-space-entry', 'electrical-work', 'fuel-transfer', 'lifting-operation']) {
    assert.ok(permitIds.includes(id), `missing permit type ${id}`);
  }
  assert.deepEqual(
    ENERGY_TYPES.map((t) => t.id),
    ['electrical', 'mechanical', 'pressure', 'thermal', 'chemical', 'gravity']
  );
});

test('seed plant has the demo equipment and permits', () => {
  const { equipment, permits } = seedPlant(NOW);
  const ids = equipment.map((e) => e.id);
  for (const id of ['P-101', 'E-201', 'F-301', 'V-401']) assert.ok(ids.includes(id), id);
  assert.equal(EQUIPMENT.length, equipment.length);
  const fuel = permits.find((p) => p.type === 'fuel-transfer');
  const hot = permits.find((p) => p.type === 'hot-work' && p.status === 'pending');
  assert.ok(fuel && hot, 'seed needs a fuel transfer and a hot-work request');
  assert.equal(fuel.equipmentId, 'P-101');
  assert.equal(hot.equipmentId, 'P-101');
  // Every isolation point references a real energy type.
  for (const e of equipment) {
    for (const point of e.isolationPoints) {
      assert.ok(e.energyTypes.includes(point.energyType), `${point.id} energy not on ${e.id}`);
    }
  }
});

test('seed demo: hot work on P-101 overlapping fuel transfer is BLOCKED with >=3 reasons', () => {
  const { equipment, permits } = seedPlant(NOW);
  const hot = permits.find((p) => p.type === 'hot-work' && p.status === 'pending');
  const result = checkPermit(hot, permits, equipment, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(result.reasons.length >= 3, `expected >=3 reasons, got ${result.reasons.length}`);
  assert.ok(codes(result).includes('SAME_EQUIPMENT_OVERLAP'));
  assert.ok(codes(result).includes('INCOMPATIBLE_SIMOPS'));
  assert.ok(codes(result).includes('MISSING_ISOLATION'));
  assert.ok(codes(result).includes('MISSING_FIRE_WATCH'));
  assert.ok(result.conflicts.includes('PTW-1001'), 'fuel transfer permit is a named conflict');
  assert.ok(result.score > 50 && result.score <= 100);
  for (const reason of result.reasons) {
    assert.ok(reason.message.length > 20, 'every reason is human-readable');
  }
});

test('seed demo fixed: shifted to the safe window, isolated, with fire watch = APPROVED', () => {
  const { equipment, permits } = seedPlant(NOW);
  const hot = permits.find((p) => p.type === 'hot-work' && p.status === 'pending');
  const safe = suggestSafeWindow(hot, permits, equipment);
  assert.ok(safe, 'a safe window exists');
  assert.ok(safe.shiftedByMinutes > 0, 'window had to move');
  const fixed = {
    ...hot,
    start: safe.start,
    end: safe.end,
    isolations: ['P-101-ISO-ELEC', 'P-101-ISO-MECH', 'P-101-ISO-PRES', 'P-101-ISO-CHEM'],
    fireWatch: 'Dedi Kurniawan',
  };
  const result = checkPermit(fixed, permits, equipment, opts);
  assert.equal(result.verdict, 'APPROVED', JSON.stringify(result.reasons, null, 2));
  assert.equal(result.score, 0);
  assert.deepEqual(result.reasons, []);
});

// ---------------------------------------------------------------------------
// Clean permit & basic rules
// ---------------------------------------------------------------------------

test('clean isolated permit with fire watch and separate approver is APPROVED', () => {
  const result = checkPermit(cleanHotWork(), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'APPROVED');
  assert.equal(result.score, 0);
  assert.deepEqual(result.conflicts, []);
});

test('isolations may be given as energy type names instead of point ids', () => {
  const permit = cleanHotWork({ isolations: ['electrical', 'mechanical', 'pressure', 'chemical'] });
  assert.equal(checkPermit(permit, [], EQUIPMENT, opts).verdict, 'APPROVED');
});

test('self-approval is blocked (case/space insensitive)', () => {
  const result = checkPermit(cleanHotWork({ approver: '  budi santoso ' }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('SELF_APPROVAL'));
});

test('missing approver is a warning, not a block', () => {
  const result = checkPermit(cleanHotWork({ approver: '' }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'WARNING');
  assert.ok(codes(result).includes('NO_APPROVER'));
});

test('expired window is blocked; completed permits are not re-blocked', () => {
  const expired = cleanHotWork({ start: at(-8), end: at(-4) });
  const result = checkPermit(expired, [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('EXPIRED_WINDOW'));

  const completed = cleanHotWork({ start: at(-8), end: at(-4), status: 'completed' });
  assert.ok(!codes(checkPermit(completed, [], EQUIPMENT, opts)).includes('EXPIRED_WINDOW'));
});

test('invalid window (end before start) is blocked', () => {
  const result = checkPermit(cleanHotWork({ start: at(14), end: at(10) }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('INVALID_WINDOW'));
});

test('duration over 12h warns about fatigue but does not block', () => {
  const result = checkPermit(cleanHotWork({ start: at(10), end: at(24) }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'WARNING');
  assert.ok(codes(result).includes('LONG_DURATION'));
  assert.ok(result.score > 0 && result.score < 35);
});

test('unknown equipment is blocked', () => {
  const result = checkPermit(cleanHotWork({ equipmentId: 'X-999' }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('UNKNOWN_EQUIPMENT'));
});

// ---------------------------------------------------------------------------
// Isolation & type-specific controls
// ---------------------------------------------------------------------------

test('each missing isolation is its own explained blocker', () => {
  const result = checkPermit(cleanHotWork({ isolations: ['P-101-ISO-ELEC'] }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  const missing = result.reasons.filter((r) => r.code === 'MISSING_ISOLATION');
  assert.equal(missing.length, 3, 'mechanical, pressure and chemical remain live');
  assert.ok(missing.some((r) => r.message.includes('P-101-ISO-PRES')), 'names the required point');
});

test('hot work without a fire watch is blocked', () => {
  const result = checkPermit(cleanHotWork({ fireWatch: false }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('MISSING_FIRE_WATCH'));
});

test('electrical work on energised E-201 without isolation is blocked twice over', () => {
  const permit = {
    id: 'PTW-ELEC', title: 'Replace breaker', type: 'electrical-work', equipmentId: 'E-201',
    requester: 'Eko Prasetyo', approver: 'Sari Wijaya',
    start: at(10), end: at(12), status: 'pending', isolations: [],
  };
  const result = checkPermit(permit, [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('MISSING_ISOLATION'));
  assert.ok(codes(result).includes('ENERGIZED_ELECTRICAL_WORK'));

  const isolated = { ...permit, isolations: ['E-201-ISO-ELEC'] };
  assert.equal(checkPermit(isolated, [], EQUIPMENT, opts).verdict, 'APPROVED');
});

function confinedEntry(overrides = {}) {
  return {
    id: 'PTW-CSE', title: 'V-401 internal inspection', type: 'confined-space-entry',
    equipmentId: 'V-401', requester: 'Fitri Rahmawati', approver: 'Sari Wijaya',
    start: at(10), end: at(14), status: 'pending',
    isolations: ['V-401-ISO-ELEC', 'V-401-ISO-MECH', 'V-401-ISO-PRES', 'V-401-ISO-THERM', 'V-401-ISO-CHEM'],
    ...overrides,
  };
}

test('confined space entry without a gas test is blocked', () => {
  const result = checkPermit(confinedEntry({ gasTest: null }), [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('MISSING_GAS_TEST'));
});

test('confined space entry with fresh, safe gas readings is approved', () => {
  const permit = confinedEntry({ gasTest: { done: true, testedAt: at(9.5), o2: 20.9, lel: 0, h2s: 0 } });
  assert.equal(checkPermit(permit, [], EQUIPMENT, opts).verdict, 'APPROVED');
});

test('unsafe atmosphere readings block entry even with a gas test', () => {
  const permit = confinedEntry({ gasTest: { done: true, testedAt: at(9.5), o2: 18.2, lel: 25, h2s: 0 } });
  const result = checkPermit(permit, [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('UNSAFE_ATMOSPHERE'));
});

test('stale gas test warns', () => {
  const permit = confinedEntry({ gasTest: { done: true, testedAt: at(5), o2: 20.9, lel: 0, h2s: 0 } });
  const result = checkPermit(permit, [], EQUIPMENT, opts);
  assert.equal(result.verdict, 'WARNING');
  assert.ok(codes(result).includes('STALE_GAS_TEST'));
});

// ---------------------------------------------------------------------------
// Overlap & SIMOPS
// ---------------------------------------------------------------------------

const fuelTransfer = {
  id: 'PTW-FUEL', title: 'Diesel transfer via P-101', type: 'fuel-transfer',
  equipmentId: 'P-101', requester: 'Ahmad Rahman', approver: 'Sari Wijaya',
  start: at(9), end: at(13), status: 'active', isolations: [],
};

test('same-equipment overlap with an active permit blocks, even if types are compatible', () => {
  const cold = {
    id: 'PTW-COLD', title: 'Replace coupling', type: 'cold-work', equipmentId: 'P-101',
    requester: 'Dewi Lestari', approver: 'Sari Wijaya', start: at(11), end: at(15),
    status: 'pending',
    isolations: ['P-101-ISO-ELEC', 'P-101-ISO-MECH', 'P-101-ISO-PRES', 'P-101-ISO-CHEM'],
  };
  const result = checkPermit(cold, [fuelTransfer], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('SAME_EQUIPMENT_OVERLAP'));
  assert.ok(!codes(result).includes('INCOMPATIBLE_SIMOPS'), 'cold work vs fuel transfer is compatible');
  assert.deepEqual(result.conflicts, ['PTW-FUEL']);
});

test('back-to-back permits on the same equipment do not overlap', () => {
  const after = cleanHotWork({ start: at(13), end: at(17) });
  const result = checkPermit(after, [fuelTransfer], EQUIPMENT, opts);
  assert.ok(!codes(result).includes('SAME_EQUIPMENT_OVERLAP'));
  assert.equal(result.verdict, 'APPROVED');
});

test('incompatible SIMOPS in the same area blocks (hot work vs fuel line transfer)', () => {
  const tankFuel = { ...fuelTransfer, id: 'PTW-FUEL-2', equipmentId: 'F-301' };
  const hotOnTank = cleanHotWork({
    equipmentId: 'T-801',
    isolations: ['T-801-ISO-PRES', 'T-801-ISO-CHEM', 'T-801-ISO-GRAV'],
  });
  const result = checkPermit(hotOnTank, [tankFuel], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('INCOMPATIBLE_SIMOPS'));
  assert.ok(!codes(result).includes('SAME_EQUIPMENT_OVERLAP'), 'different equipment, same Tank Farm area');
});

test('incompatible types in different areas do not conflict', () => {
  const farFuel = { ...fuelTransfer, id: 'PTW-FUEL-3', equipmentId: 'F-301' }; // Tank Farm
  const result = checkPermit(cleanHotWork(), [farFuel], EQUIPMENT, opts); // P-101, Pump Bay A
  assert.equal(result.verdict, 'APPROVED');
});

test('compatible work on adjacent equipment in the same area warns', () => {
  const adjacentCold = {
    id: 'PTW-ADJ', title: 'C-501 filter change', type: 'cold-work', equipmentId: 'C-501',
    requester: 'Dewi Lestari', approver: 'Sari Wijaya', start: at(11), end: at(15),
    status: 'active',
    isolations: ['C-501-ISO-ELEC', 'C-501-ISO-MECH', 'C-501-ISO-PRES', 'C-501-ISO-THERM'],
  };
  const result = checkPermit(cleanHotWork(), [adjacentCold], EQUIPMENT, opts);
  assert.equal(result.verdict, 'WARNING');
  assert.ok(codes(result).includes('ADJACENT_EQUIPMENT_CONFLICT'));
  assert.deepEqual(result.conflicts, ['PTW-ADJ']);
});

test('overlap with a merely pending permit warns instead of blocking', () => {
  const pendingFuel = { ...fuelTransfer, status: 'pending' };
  const result = checkPermit(cleanHotWork(), [pendingFuel], EQUIPMENT, opts);
  assert.equal(result.verdict, 'WARNING');
  assert.ok(codes(result).includes('PENDING_OVERLAP'));
  assert.ok(codes(result).includes('INCOMPATIBLE_SIMOPS_PENDING'));
});

test('completed and cancelled permits never conflict', () => {
  const done = { ...fuelTransfer, status: 'completed' };
  const cancelled = { ...fuelTransfer, id: 'PTW-FUEL-4', status: 'cancelled' };
  const result = checkPermit(cleanHotWork(), [done, cancelled], EQUIPMENT, opts);
  assert.equal(result.verdict, 'APPROVED');
});

test('a permit never conflicts with itself', () => {
  const permit = cleanHotWork({ status: 'approved' });
  assert.equal(checkPermit(permit, [permit], EQUIPMENT, opts).verdict, 'APPROVED');
});

test('lifting over live equipment in the same area is blocked', () => {
  const lift = {
    id: 'PTW-LIFT', title: 'Lift spare motor', type: 'lifting-operation', equipmentId: 'CR-701',
    requester: 'Gilang Ramadhan', approver: 'Sari Wijaya', start: at(10), end: at(12),
    status: 'pending', isolations: ['CR-701-ISO-MECH'],
  };
  const result = checkPermit(lift, [fuelTransfer], EQUIPMENT, opts);
  assert.equal(result.verdict, 'BLOCKED');
  assert.ok(codes(result).includes('LIFTING_OVER_LIVE_EQUIPMENT'));
});

// ---------------------------------------------------------------------------
// Register queries
// ---------------------------------------------------------------------------

test('listBlockedPermits finds the seed hot-work request and nothing else', () => {
  const { equipment, permits } = seedPlant(NOW);
  const blocked = listBlockedPermits(permits, equipment, opts);
  assert.deepEqual(blocked.map((b) => b.permitId), ['PTW-1002']);
  assert.ok(blocked[0].reasons.length >= 3);
  assert.equal(blocked[0].permit.type, 'hot-work');
});

test('getEquipmentStatus reports in-use, reserved, available and next free time', () => {
  const { permits } = seedPlant(NOW);

  const pump = getEquipmentStatus('P-101', permits, NOW);
  assert.equal(pump.status, 'in-use');
  assert.deepEqual(pump.activePermitIds, ['PTW-1001']);
  assert.equal(pump.nextAvailableAt, at(3));
  assert.equal(pump.isAvailable, false);

  const panel = getEquipmentStatus('E-201', permits, NOW);
  assert.equal(panel.status, 'reserved');
  assert.deepEqual(panel.upcomingPermitIds, ['PTW-1004']);
  assert.equal(panel.nextPermitAt, at(5));

  const line = getEquipmentStatus('F-301', permits, NOW);
  assert.equal(line.status, 'available');
  assert.equal(line.isAvailable, true);
  assert.equal(line.nextAvailableAt, null);
});

test('getEquipmentStatus flags two confirmed overlapping permits as a conflict', () => {
  const clash = [
    { ...fuelTransfer, start: at(-1), end: at(3) },
    { ...fuelTransfer, id: 'PTW-FUEL-9', start: at(-2), end: at(2) },
  ];
  const status = getEquipmentStatus('P-101', clash, NOW);
  assert.equal(status.status, 'conflict');
  assert.equal(status.nextAvailableAt, at(3));
});

// ---------------------------------------------------------------------------
// Safe window suggestion
// ---------------------------------------------------------------------------

test('suggestSafeWindow returns the original window when already safe', () => {
  const safe = suggestSafeWindow(cleanHotWork(), [], EQUIPMENT);
  assert.equal(safe.start, at(10));
  assert.equal(safe.end, at(14));
  assert.equal(safe.shiftedByMinutes, 0);
  assert.deepEqual(safe.conflictsAvoided, []);
});

test('suggestSafeWindow shifts past the conflicting permit plus a buffer, preserving duration', () => {
  const safe = suggestSafeWindow(cleanHotWork(), [fuelTransfer], EQUIPMENT);
  assert.equal(safe.start, at(13.5), 'fuel transfer ends 13:00 + 30 min buffer');
  assert.equal(safe.end, at(17.5), '4-hour duration preserved');
  assert.equal(safe.shiftedByMinutes, 210);
  assert.deepEqual(safe.conflictsAvoided, ['PTW-FUEL']);
});

test('suggestSafeWindow chains past consecutive conflicts', () => {
  const second = { ...fuelTransfer, id: 'PTW-FUEL-5', start: at(13.5), end: at(18) };
  const safe = suggestSafeWindow(cleanHotWork(), [fuelTransfer, second], EQUIPMENT);
  assert.equal(safe.start, at(18.5));
  assert.deepEqual(safe.conflictsAvoided.sort(), ['PTW-FUEL', 'PTW-FUEL-5']);
});

test('suggestSafeWindow ignores pending and far-away permits', () => {
  const pending = { ...fuelTransfer, status: 'pending' };
  const far = { ...fuelTransfer, id: 'PTW-FUEL-6', equipmentId: 'F-301' };
  const safe = suggestSafeWindow(cleanHotWork(), [pending, far], EQUIPMENT);
  assert.equal(safe.shiftedByMinutes, 0);
});

test('suggested window really is conflict-free under checkPermit', () => {
  const { equipment, permits } = seedPlant(NOW);
  const hot = permits.find((p) => p.id === 'PTW-1002');
  const safe = suggestSafeWindow(hot, permits, equipment);
  const moved = {
    ...hot, start: safe.start, end: safe.end,
    isolations: ['P-101-ISO-ELEC', 'P-101-ISO-MECH', 'P-101-ISO-PRES', 'P-101-ISO-CHEM'],
    fireWatch: true,
  };
  const result = checkPermit(moved, permits, equipment, opts);
  assert.ok(!codes(result).includes('SAME_EQUIPMENT_OVERLAP'));
  assert.ok(!codes(result).includes('INCOMPATIBLE_SIMOPS'));
});
