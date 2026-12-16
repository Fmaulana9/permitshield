// PermitShield backend: UI Kit resolver + Rovo agent / MCP action handlers.
//
// All safety logic lives in ./lib/engine.js (pure, unit-tested). This file
// only loads/saves state in Forge KVS, normalises engine output into a
// stable shape for the frontend and for Rovo, and never throws across the
// resolver/action boundary — failures come back as { error: "..." }.

import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  seedPlant,
  checkPermit,
  listBlockedPermits,
  getEquipmentStatus,
  suggestSafeWindow,
  EQUIPMENT,
  PERMIT_TYPES,
  ENERGY_TYPES,
} from './lib/engine.js';

const STATE_KEY = 'permitshield-state-v1';

// ---------------------------------------------------------------------------
// Normalisation helpers (engine constants/state may be arrays of strings,
// arrays of objects, or id-keyed objects — accept all of them).
// ---------------------------------------------------------------------------

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([id, v]) =>
      v && typeof v === 'object' ? { id, ...v } : { id, name: String(v) },
    );
  }
  return [];
}

function normaliseEquipment(list) {
  return asArray(list).map((item, i) => {
    if (typeof item === 'string') return { id: item, name: item };
    const id = String(item.id ?? item.equipmentId ?? item.key ?? `equipment-${i + 1}`);
    return {
      ...item,
      id,
      name: String(item.name ?? item.label ?? item.title ?? id),
    };
  });
}

function normaliseOptions(list) {
  return asArray(list).map((item) => {
    if (typeof item === 'string') return { id: item, label: item };
    const id = String(item.id ?? item.value ?? item.key ?? item.name ?? item.label ?? '');
    return { id, label: String(item.label ?? item.name ?? item.title ?? id) };
  }).filter((o) => o.id);
}

function normalisePermit(raw, fallbackId) {
  const p = raw && typeof raw === 'object' ? raw : {};
  // The engine reads start/end (or startsAt/endsAt); the UI and Rovo inputs
  // use startISO/endISO. Keep both spellings in sync so neither side breaks.
  const startISO = String(p.startISO ?? p.start ?? p.startsAt ?? '');
  const endISO = String(p.endISO ?? p.end ?? p.endsAt ?? '');
  return {
    id: String(p.id ?? fallbackId ?? ''),
    equipmentId: String(p.equipmentId ?? ''),
    type: String(p.type ?? 'cold-work'),
    title: String(p.title ?? 'Untitled permit'),
    requester: String(p.requester ?? ''),
    approver: String(p.approver ?? ''),
    startISO,
    endISO,
    start: startISO,
    end: endISO,
    isolations: Array.isArray(p.isolations)
      ? p.isolations.map(String)
      : typeof p.isolations === 'string' && p.isolations.trim()
        ? p.isolations.split(',').map((s) => s.trim()).filter(Boolean)
        : [],
    // Preserve rich engine shapes: gasTest may be {done, testedAt, o2, lel,
    // h2s} and fireWatch may be the fire watch's name.
    gasTest:
      p.gasTest && typeof p.gasTest === 'object'
        ? p.gasTest
        : p.gasTest === true || p.gasTest === 'true',
    fireWatch:
      typeof p.fireWatch === 'string' && p.fireWatch !== 'true' && p.fireWatch !== 'false'
        ? p.fireWatch
        : p.fireWatch === true || p.fireWatch === 'true',
    status: String(p.status ?? 'pending'),
  };
}

function verdictOf(result) {
  if (!result || typeof result !== 'object') return 'UNKNOWN';
  const raw =
    result.verdict ?? result.status ?? result.level ??
    (result.blocked === true ? 'BLOCKED' : undefined) ??
    (result.safe === true || result.ok === true ? 'SAFE' : undefined) ??
    (result.safe === false || result.ok === false ? 'BLOCKED' : undefined);
  const v = String(raw ?? 'UNKNOWN').toUpperCase();
  if (v.includes('BLOCK') || v.includes('UNSAFE') || v.includes('DENY') || v.includes('REJECT')) return 'BLOCKED';
  if (v.includes('CAUTION') || v.includes('WARN') || v.includes('CONDITIONAL')) return 'CAUTION';
  if (v.includes('SAFE') || v.includes('OK') || v.includes('APPROV') || v.includes('CLEAR')) return 'SAFE';
  return v;
}

function reasonsOf(result) {
  if (!result || typeof result !== 'object') return [];
  const list = result.reasons ?? result.issues ?? result.problems ?? result.messages ?? result.explanations;
  if (Array.isArray(list)) {
    return list.map((r) =>
      typeof r === 'string' ? r : String(r?.message ?? r?.reason ?? r?.text ?? JSON.stringify(r)),
    );
  }
  if (typeof result.reason === 'string') return [result.reason];
  if (typeof result.message === 'string') return [result.message];
  return [];
}

// Run the engine check for one permit and shape it for UI / Rovo alike.
function evaluate(permit, permits, equipment) {
  const others = permits.filter((p) => p.id !== permit.id);
  let raw;
  try {
    raw = checkPermit(permit, others, equipment);
  } catch (err) {
    return { verdict: 'UNKNOWN', reasons: [`Safety check failed: ${err.message}`], conflicts: [], safeWindow: null, raw: null };
  }
  const verdict = verdictOf(raw);
  let safeWindow = raw?.safeWindow ?? raw?.suggestedWindow ?? raw?.suggestion ?? null;
  if (!safeWindow && verdict !== 'SAFE' && typeof suggestSafeWindow === 'function') {
    try {
      safeWindow = suggestSafeWindow(permit, others) ?? null;
    } catch {
      safeWindow = null;
    }
  }
  return {
    // SAFE / CAUTION / BLOCKED for UI + Rovo; engine says APPROVED / WARNING.
    verdict,
    rawVerdict: raw?.verdict ?? null,
    score: typeof raw?.score === 'number' ? raw.score : null,
    reasons: reasonsOf(raw),
    reasonDetails: Array.isArray(raw?.reasons) ? raw.reasons : [],
    conflicts: Array.isArray(raw?.conflicts) ? raw.conflicts : [],
    safeWindow,
    raw: raw ?? null,
  };
}

// ---------------------------------------------------------------------------
// State: { equipment, permits, seededAt } in KVS; seed on first use.
// ---------------------------------------------------------------------------

function seedState() {
  const seed = seedPlant() ?? {};
  const equipment = normaliseEquipment(seed.equipment ?? EQUIPMENT);
  const permits = asArray(seed.permits).map((p, i) => normalisePermit(p, `permit-${i + 1}`));
  return { equipment, permits, seededAt: new Date().toISOString() };
}

async function loadState() {
  const stored = await kvs.get(STATE_KEY);
  if (stored && Array.isArray(stored.permits) && Array.isArray(stored.equipment)) {
    return {
      equipment: normaliseEquipment(stored.equipment),
      permits: stored.permits.map((p, i) => normalisePermit(p, `permit-${i + 1}`)),
      seededAt: stored.seededAt ?? null,
    };
  }
  const seeded = seedState();
  await kvs.set(STATE_KEY, seeded);
  return seeded;
}

async function saveState(state) {
  await kvs.set(STATE_KEY, state);
  return state;
}

// Full view model for the project page / issue panel.
function buildView(state) {
  const now = new Date();
  const verdicts = {};
  for (const permit of state.permits) {
    verdicts[permit.id] = evaluate(permit, state.permits, state.equipment);
  }

  let blocked = [];
  try {
    const rawBlocked = listBlockedPermits(state.permits, state.equipment) ?? [];
    blocked = asArray(rawBlocked).map((entry) => {
      const permit = normalisePermit(entry?.permit ?? entry, entry?.permit?.id ?? entry?.id);
      const known = state.permits.find((p) => p.id === permit.id) ?? permit;
      const check = verdicts[known.id] ?? evaluate(known, state.permits, state.equipment);
      return {
        permit: known,
        verdict: 'BLOCKED',
        reasons: reasonsOf(entry).length ? reasonsOf(entry) : check.reasons,
        safeWindow: check.safeWindow,
      };
    });
  } catch {
    // Fall back to the per-permit verdicts we already computed.
    blocked = state.permits
      .filter((p) => verdicts[p.id]?.verdict === 'BLOCKED')
      .map((p) => ({ permit: p, verdict: 'BLOCKED', reasons: verdicts[p.id].reasons, safeWindow: verdicts[p.id].safeWindow }));
  }

  const equipmentStatus = state.equipment.map((equipment) => {
    let status = null;
    try {
      status = getEquipmentStatus(equipment.id, state.permits, now) ?? null;
    } catch (err) {
      status = { error: err.message };
    }
    return { equipment, status };
  });

  return {
    equipment: state.equipment,
    permits: state.permits,
    permitTypes: normaliseOptions(PERMIT_TYPES),
    energyTypes: normaliseOptions(ENERGY_TYPES),
    verdicts,
    blocked,
    equipmentStatus,
    seededAt: state.seededAt ?? null,
    nowISO: now.toISOString(),
  };
}

function fail(err) {
  console.error('PermitShield error:', err);
  return { error: err?.message ? String(err.message) : 'Unexpected PermitShield error.' };
}

// ---------------------------------------------------------------------------
// UI Kit resolver
// ---------------------------------------------------------------------------

const resolver = new Resolver();

resolver.define('getState', async () => {
  try {
    return buildView(await loadState());
  } catch (err) {
    return fail(err);
  }
});

resolver.define('seedDemo', async () => {
  try {
    return buildView(await saveState(seedState()));
  } catch (err) {
    return fail(err);
  }
});

resolver.define('resetDemo', async () => {
  try {
    await kvs.delete(STATE_KEY);
    return buildView(await saveState(seedState()));
  } catch (err) {
    return fail(err);
  }
});

// Check a proposed permit without saving it. Payload: { permit } or fields.
resolver.define('checkPermit', async (req) => {
  try {
    const state = await loadState();
    const permit = normalisePermit(req?.payload?.permit ?? req?.payload, 'proposed');
    if (!permit.equipmentId) return { error: 'Choose a piece of equipment first.' };
    return { permit, check: evaluate(permit, state.permits, state.equipment) };
  } catch (err) {
    return fail(err);
  }
});

// Add a permit to the stored state, returning its verdict + refreshed view.
resolver.define('addPermit', async (req) => {
  try {
    const state = await loadState();
    const incoming = req?.payload?.permit ?? req?.payload ?? {};
    const permit = normalisePermit(
      { ...incoming, id: incoming.id || `permit-${Date.now().toString(36)}` },
      undefined,
    );
    if (!permit.equipmentId) return { error: 'Choose a piece of equipment first.' };
    if (!permit.startISO || !permit.endISO) return { error: 'Start and end times are required.' };
    const check = evaluate(permit, state.permits, state.equipment);
    state.permits = [...state.permits, permit];
    await saveState(state);
    return { permit, check, view: buildView(state) };
  } catch (err) {
    return fail(err);
  }
});

export const handler = resolver.getDefinitions();

// ---------------------------------------------------------------------------
// Rovo agent / MCP actions (read-only, actionVerb GET).
// Payload is the action inputs object; return plain JSON for the agent.
// ---------------------------------------------------------------------------

export async function checkPermitSafety(payload) {
  try {
    const input = payload ?? {};
    const state = await loadState();
    let permit;
    if (input.permitId) {
      permit = state.permits.find((p) => p.id === String(input.permitId));
      if (!permit) {
        return {
          error: `No permit with id "${input.permitId}". Known permit ids: ${state.permits.map((p) => p.id).join(', ') || '(none)'}.`,
        };
      }
    } else {
      if (!input.equipmentId) {
        return {
          error: 'Give a permitId, or describe the proposed permit with at least equipmentId, type, startISO and endISO.',
          equipment: state.equipment,
          permitTypes: normaliseOptions(PERMIT_TYPES),
          energyTypes: normaliseOptions(ENERGY_TYPES),
        };
      }
      permit = normalisePermit({ ...input, id: 'proposed' });
    }
    const check = evaluate(permit, state.permits, state.equipment);
    return {
      permit,
      verdict: check.verdict,
      engineVerdict: check.rawVerdict,
      riskScore: check.score,
      reasons: check.reasons,
      conflicts: check.conflicts,
      safeWindow: check.safeWindow,
    };
  } catch (err) {
    return fail(err);
  }
}

export async function listBlockedPermitsAction(payload) {
  try {
    const state = await loadState();
    const view = buildView(state);
    const equipmentId = payload?.equipmentId ? String(payload.equipmentId) : null;
    const blocked = equipmentId
      ? view.blocked.filter((b) => b.permit.equipmentId === equipmentId)
      : view.blocked;
    return {
      blockedCount: blocked.length,
      totalPermits: state.permits.length,
      blocked: blocked.map((b) => ({
        permit: b.permit,
        verdict: b.verdict,
        reasons: b.reasons,
        safeWindow: b.safeWindow,
      })),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function getEquipmentStatusAction(payload) {
  try {
    const state = await loadState();
    const view = buildView(state);
    const equipmentId = payload?.equipmentId ? String(payload.equipmentId) : null;
    if (equipmentId) {
      const entry = view.equipmentStatus.find((e) => e.equipment.id === equipmentId);
      if (!entry) {
        return {
          error: `No equipment with id "${equipmentId}". Known equipment: ${state.equipment.map((e) => `${e.id} (${e.name})`).join(', ') || '(none)'}.`,
        };
      }
      return { equipment: entry.equipment, status: entry.status, nowISO: view.nowISO };
    }
    return { equipmentStatus: view.equipmentStatus, nowISO: view.nowISO };
  } catch (err) {
    return fail(err);
  }
}
