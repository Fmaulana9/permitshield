import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Compact issue-panel summary: how many permits are blocked, the worst
// offenders, and a hint to open the PermitShield project page for detail.

function verdictAppearance(verdict) {
  if (verdict === 'SAFE') return 'success';
  if (verdict === 'BLOCKED') return 'removed';
  if (verdict === 'CAUTION') return 'moved';
  return 'default';
}

const App = () => {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const data = await invoke('getState');
      if (!data || data.error) {
        setError(data?.error ?? 'PermitShield returned no data.');
        setView(null);
      } else {
        setError(null);
        setView(data);
      }
    } catch (err) {
      setError(`Could not load PermitShield state: ${err.message ?? err}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading && !view) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner />
        <Text>Checking permits…</Text>
      </Inline>
    );
  }

  const permits = view?.permits ?? [];
  const blocked = view?.blocked ?? [];
  const counts = { SAFE: 0, CAUTION: 0, BLOCKED: 0 };
  for (const permit of permits) {
    const verdict = view?.verdicts?.[permit.id]?.verdict;
    if (counts[verdict] !== undefined) counts[verdict] += 1;
  }

  return (
    <Stack space="space.150">
      <Heading as="h3">PermitShield</Heading>

      {error ? (
        <SectionMessage appearance="error" title="PermitShield unavailable">
          <Text>{error}</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance="success">{counts.SAFE} safe</Lozenge>
            <Lozenge appearance="moved">{counts.CAUTION} caution</Lozenge>
            <Lozenge appearance="removed">{counts.BLOCKED} blocked</Lozenge>
          </Inline>
          <Text>
            {permits.length} permit(s) on this plant
            {blocked.length > 0 ? ` — ${blocked.length} must not proceed.` : ' — nothing blocked.'}
          </Text>

          {blocked.slice(0, 3).map(({ permit, reasons }) => (
            <Stack key={permit.id} space="space.050">
              <Inline space="space.100" alignBlock="center">
                <Text>
                  <Strong>{permit.title}</Strong>
                </Text>
                <Lozenge appearance={verdictAppearance('BLOCKED')}>BLOCKED</Lozenge>
              </Inline>
              {(reasons ?? []).slice(0, 2).map((reason, i) => (
                <Text key={i}>• {String(reason)}</Text>
              ))}
            </Stack>
          ))}
          {blocked.length > 3 ? <Text>…and {blocked.length - 3} more blocked permit(s).</Text> : null}
        </Stack>
      )}

      <Text>
        Open the <Strong>PermitShield</Strong> tab on this project to check a new permit, see
        equipment status and suggested safe windows — or ask the PermitShield Rovo agent.
      </Text>
      <Button isDisabled={loading} onClick={load}>
        Refresh
      </Button>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
