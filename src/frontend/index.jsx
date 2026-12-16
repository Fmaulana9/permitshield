import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// ---------------------------------------------------------------------------
// Small display helpers (engine verdicts/statuses arrive normalised from the
// resolver, but stay defensive about nested shapes).
// ---------------------------------------------------------------------------

function verdictAppearance(verdict) {
  if (verdict === 'SAFE') return 'success';
  if (verdict === 'BLOCKED') return 'removed';
  if (verdict === 'CAUTION') return 'moved';
  return 'default';
}

function VerdictBadge({ verdict }) {
  return <Lozenge appearance={verdictAppearance(verdict)}>{verdict || 'UNKNOWN'}</Lozenge>;
}

function summarise(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(summarise).join(', ') || '—';
  const preferred =
    value.status ?? value.state ?? value.label ?? value.name ?? value.message ?? value.summary;
  const extras = Object.entries(value)
    .filter(([k, v]) => !['status', 'state', 'label', 'name', 'message', 'summary'].includes(k) && v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${summarise(v)}`);
  return [preferred ? String(preferred) : null, ...extras].filter(Boolean).join(' · ') || '—';
}

function windowText(safeWindow) {
  if (!safeWindow) return null;
  if (typeof safeWindow === 'string') return safeWindow;
  const start = safeWindow.startISO ?? safeWindow.start;
  const end = safeWindow.endISO ?? safeWindow.end;
  if (start && end) return `${start} → ${end}`;
  return summarise(safeWindow);
}

function Reasons({ reasons }) {
  if (!reasons || reasons.length === 0) return null;
  return (
    <Stack space="space.050">
      {reasons.map((reason, i) => (
        <Text key={i}>• {String(reason)}</Text>
      ))}
    </Stack>
  );
}

function defaultWindow() {
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setHours(8, 0, 0, 0);
  const end = new Date(start.getTime() + 4 * 60 * 60 * 1000);
  return { startISO: start.toISOString(), endISO: end.toISOString() };
}

// ---------------------------------------------------------------------------
// Project page
// ---------------------------------------------------------------------------

const App = () => {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [checkResult, setCheckResult] = useState(null);

  const [title, setTitle] = useState('');
  const [equipmentId, setEquipmentId] = useState(null);
  const [permitType, setPermitType] = useState(null);
  const [requester, setRequester] = useState('');
  const [approver, setApprover] = useState('');
  const [startISO, setStartISO] = useState(() => defaultWindow().startISO);
  const [endISO, setEndISO] = useState(() => defaultWindow().endISO);
  const [isolations, setIsolations] = useState({});
  const [gasTest, setGasTest] = useState(false);
  const [fireWatch, setFireWatch] = useState(false);

  const applyView = useCallback((data) => {
    if (!data || data.error) {
      setError(data?.error ?? 'PermitShield returned no data.');
      return;
    }
    setError(null);
    setView(data);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      applyView(await invoke('getState'));
    } catch (err) {
      setError(`Could not load PermitShield state: ${err.message ?? err}`);
    } finally {
      setLoading(false);
    }
  }, [applyView]);

  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(String(err.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const proposedPermit = () => ({
    title: title.trim() || 'Untitled permit',
    equipmentId: equipmentId?.value ?? '',
    type: permitType?.value ?? '',
    requester: requester.trim(),
    approver: approver.trim(),
    startISO: startISO.trim(),
    endISO: endISO.trim(),
    isolations: Object.keys(isolations).filter((k) => isolations[k]),
    gasTest,
    fireWatch,
    status: 'pending',
  });

  const onCheck = () =>
    run(async () => {
      const data = await invoke('checkPermit', { permit: proposedPermit() });
      if (data?.error) {
        setError(data.error);
        setCheckResult(null);
        return;
      }
      setError(null);
      setCheckResult(data);
    });

  const onAdd = () =>
    run(async () => {
      const data = await invoke('addPermit', { permit: proposedPermit() });
      if (data?.error) {
        setError(data.error);
        return;
      }
      setError(null);
      setCheckResult({ permit: data.permit, check: data.check });
      if (data.view) applyView(data.view);
    });

  if (loading && !view) {
    return (
      <Stack space="space.200">
        <Heading as="h1">PermitShield</Heading>
        <Inline space="space.100" alignBlock="center">
          <Spinner />
          <Text>Loading permits…</Text>
        </Inline>
      </Stack>
    );
  }

  const equipmentOptions = (view?.equipment ?? []).map((e) => ({ label: `${e.name} (${e.id})`, value: e.id }));
  const typeOptions = (view?.permitTypes ?? []).map((t) => ({ label: t.label, value: t.id }));
  const equipmentName = (id) => view?.equipment?.find((e) => e.id === id)?.name ?? id;

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h1">PermitShield</Heading>
        <Text>
          Permit-to-work safety checks: conflicting permits, missing isolations, gas tests, fire
          watch and segregation of duties — before anyone starts work.
        </Text>
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy} onClick={() => run(async () => applyView(await invoke('seedDemo')))}>
            Seed demo plant
          </Button>
          <Button isDisabled={busy} onClick={() => run(async () => applyView(await invoke('resetDemo')))}>
            Reset demo
          </Button>
          <Button isDisabled={busy} onClick={load}>
            Refresh
          </Button>
        </Inline>
      </Stack>

      {error ? (
        <SectionMessage appearance="error" title="Something went wrong">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {view && view.blocked.length > 0 ? (
        <SectionMessage appearance="warning" title={`${view.blocked.length} blocked permit(s) must not proceed`}>
          <Text>See the blocked list below for the reasons.</Text>
        </SectionMessage>
      ) : null}

      <Stack space="space.150">
        <Heading as="h2">Equipment status</Heading>
        {(view?.equipmentStatus ?? []).map(({ equipment, status }) => (
          <Inline key={equipment.id} space="space.150" alignBlock="center">
            <Box>
              <Text>
                <Strong>{equipment.name}</Strong> ({equipment.id})
              </Text>
            </Box>
            <Text>{summarise(status)}</Text>
          </Inline>
        ))}
        {(view?.equipmentStatus ?? []).length === 0 ? <Text>No equipment yet — seed the demo plant.</Text> : null}
      </Stack>

      <Stack space="space.150">
        <Heading as="h2">Permits</Heading>
        {(view?.permits ?? []).map((permit) => {
          const check = view.verdicts?.[permit.id];
          return (
            <Box key={permit.id}>
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center">
                  <Text>
                    <Strong>{permit.title}</Strong>
                  </Text>
                  <VerdictBadge verdict={check?.verdict} />
                  <Lozenge>{permit.status}</Lozenge>
                </Inline>
                <Text>
                  {permit.id} · {permit.type} · {equipmentName(permit.equipmentId)} · {permit.startISO} →{' '}
                  {permit.endISO}
                </Text>
                <Text>
                  Requester: {permit.requester || '—'} · Approver: {permit.approver || '—'} · Isolations:{' '}
                  {permit.isolations.join(', ') || 'none'} · Gas test: {permit.gasTest ? 'yes' : 'no'} · Fire watch:{' '}
                  {permit.fireWatch ? (typeof permit.fireWatch === 'string' ? permit.fireWatch : 'yes') : 'no'}
                </Text>
                <Reasons reasons={check?.reasons} />
                {windowText(check?.safeWindow) ? (
                  <Text>Suggested safe window: {windowText(check.safeWindow)}</Text>
                ) : null}
              </Stack>
            </Box>
          );
        })}
        {(view?.permits ?? []).length === 0 ? <Text>No permits yet.</Text> : null}
      </Stack>

      <Stack space="space.150">
        <Heading as="h2">Blocked permits</Heading>
        {(view?.blocked ?? []).map(({ permit, reasons, safeWindow }) => (
          <Box key={permit.id}>
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center">
                <Text>
                  <Strong>{permit.title}</Strong> ({permit.id})
                </Text>
                <VerdictBadge verdict="BLOCKED" />
              </Inline>
              <Reasons reasons={reasons} />
              {windowText(safeWindow) ? <Text>Suggested safe window: {windowText(safeWindow)}</Text> : null}
            </Stack>
          </Box>
        ))}
        {(view?.blocked ?? []).length === 0 ? <Text>Nothing is blocked right now.</Text> : null}
      </Stack>

      <Stack space="space.150">
        <Heading as="h2">New permit</Heading>

        <Box>
          <Label labelFor="permit-title">Title</Label>
          <Textfield
            id="permit-title"
            placeholder="e.g. Weld repair on pump casing"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Box>

        <Box>
          <Label labelFor="permit-equipment">Equipment</Label>
          <Select
            inputId="permit-equipment"
            placeholder="Choose equipment"
            options={equipmentOptions}
            value={equipmentId}
            onChange={(option) => setEquipmentId(option)}
          />
        </Box>

        <Box>
          <Label labelFor="permit-type">Permit type</Label>
          <Select
            inputId="permit-type"
            placeholder="Choose permit type"
            options={typeOptions}
            value={permitType}
            onChange={(option) => setPermitType(option)}
          />
        </Box>

        <Inline space="space.200">
          <Box>
            <Label labelFor="permit-requester">Requester</Label>
            <Textfield id="permit-requester" value={requester} onChange={(e) => setRequester(e.target.value)} />
          </Box>
          <Box>
            <Label labelFor="permit-approver">Approver (must differ from requester)</Label>
            <Textfield id="permit-approver" value={approver} onChange={(e) => setApprover(e.target.value)} />
          </Box>
        </Inline>

        <Inline space="space.200">
          <Box>
            <Label labelFor="permit-start">Start (ISO 8601)</Label>
            <Textfield id="permit-start" value={startISO} onChange={(e) => setStartISO(e.target.value)} />
          </Box>
          <Box>
            <Label labelFor="permit-end">End (ISO 8601)</Label>
            <Textfield id="permit-end" value={endISO} onChange={(e) => setEndISO(e.target.value)} />
          </Box>
        </Inline>

        <Box>
          <Label>Energy isolations in place</Label>
          <Stack space="space.050">
            {(view?.energyTypes ?? []).map((energy) => (
              <Checkbox
                key={energy.id}
                label={energy.label}
                isChecked={Boolean(isolations[energy.id])}
                onChange={(e) => setIsolations((prev) => ({ ...prev, [energy.id]: e.target.checked }))}
              />
            ))}
          </Stack>
        </Box>

        <Inline space="space.200">
          <Checkbox label="Gas test done" isChecked={gasTest} onChange={(e) => setGasTest(e.target.checked)} />
          <Checkbox label="Fire watch assigned" isChecked={fireWatch} onChange={(e) => setFireWatch(e.target.checked)} />
        </Inline>

        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy} onClick={onCheck}>
            Check safety
          </Button>
          <Button isDisabled={busy} onClick={onAdd}>
            Add permit
          </Button>
        </Inline>
      </Stack>

      {checkResult ? (
        <Stack space="space.100">
          <Heading as="h2">Check result</Heading>
          <Inline space="space.100" alignBlock="center">
            <Text>
              <Strong>{checkResult.permit?.title}</Strong> on {equipmentName(checkResult.permit?.equipmentId)}
            </Text>
            <VerdictBadge verdict={checkResult.check?.verdict} />
          </Inline>
          <Reasons reasons={checkResult.check?.reasons} />
          {(checkResult.check?.conflicts ?? []).length > 0 ? (
            <Text>Conflicts: {summarise(checkResult.check.conflicts)}</Text>
          ) : null}
          {windowText(checkResult.check?.safeWindow) ? (
            <Text>Suggested safe window: {windowText(checkResult.check.safeWindow)}</Text>
          ) : null}
          {checkResult.check?.verdict === 'SAFE' ? (
            <Text>No conflicts or missing safeguards found for this window.</Text>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
