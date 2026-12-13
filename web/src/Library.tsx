import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Clock3, Code, ListFilter, Search, X } from '@keyline-icons/react/duotone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { canStopAttempt, dateLabel, runtimeName, statusLabel } from './model';
import type { Catalog, PastAttempt, Problem } from './model';
import { Dialog, TextMarkdown } from './ui';
import { ExerciseIcon, topic } from './ExerciseIcon';

type Selection = { problem: Problem; seed?: string };

function ExerciseMeta({ problem }: { problem: Problem }) {
  return (
    <span className="exercise-meta">
      <span><Code size={16} aria-hidden="true" /> {runtimeName(problem.runtime)}</span>
      <span><Clock3 size={15} aria-hidden="true" /> {problem.durationMinutes} min</span>
    </span>
  );
}

export function Library({
  catalog,
  creating,
  showHistory,
  onCreate,
  onOpen,
  onStop,
}: {
  catalog: Catalog;
  creating: boolean;
  showHistory: boolean;
  onCreate: (id: string, seed?: string) => void;
  onOpen: (id: string) => void;
  onStop: (attempt: PastAttempt) => void;
}) {
  const [query, setQuery] = useState('');
  const [runtime, setRuntime] = useState('');
  const [allAttempts, setAllAttempts] = useState(false);
  const [preview, setPreview] = useState<Selection | null>(null);
  const catalogList = useRef<HTMLDivElement>(null);
  const full = catalog.availableWorkbenches === 0;
  const current = catalog.attempts.find(a => a.status === 'active') ??
    catalog.attempts.find(a => canStopAttempt(a));
  const today = new Date();
  const daily = catalog.problems[Math.floor(today.getTime() / 86400000) % catalog.problems.length];
  const featured = current ? catalog.problems.find(p => p.id === current.problemId) : daily;
  function choose(problem: Problem, seed?: string) {
    if (full && problem.prompt) setPreview({ problem, seed });
    else onCreate(problem.id, seed);
  }
  const stackNames = new Map(catalog.problems.map((p) => [p.id, runtimeName(p.runtime)]));
  const runtimes = [...new Set(catalog.problems.map((p) => p.runtime))].sort();
  const filtered = catalog.problems.filter(
    (p) =>
      (!runtime || p.runtime === runtime) &&
      (p.title + ' ' + p.description + ' ' + topic(p.id) + ' ' + runtimeName(p.runtime))
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const resultIds = filtered.map((p) => p.id).join(' ');
  useLayoutEffect(() => {
    const list = catalogList.current;
    if (!list || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = list.animate(
      [
        { opacity: 0.82, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 230, easing: 'ease-out' },
    );
    return () => animation.cancel();
  }, [resultIds]);
  const attempts = allAttempts ? catalog.attempts : catalog.attempts.slice(0, 4);

  return (
    <main className="page library">
      {(current || daily) && (
        <section className="skyline daily-panel" aria-label={current ? 'Current attempt' : 'The Daily'}>
          <div className="daily-copy">
            <div className="daily-label">
              <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
                <path d="M8 0h2v4h2v2h2v2h4v2h-4v2h-2v2h-2v4H8v-4H6v-2H4v-2H0V8h4V6h2V4h2z" />
              </svg>
              {current ? statusLabel(current.status) : 'Daily challenge'}
            </div>
            <h2>{current?.title ?? daily.title}</h2>
            {featured && <p>{featured.description}</p>}
            <div className="daily-actions">
              {current ? (
                <>
                  <Button className="primary" onClick={() => onOpen(current.id)}>
                    {current.status === 'active' ? 'Resume' : 'Open attempt'} <ArrowRight />
                  </Button>
                  <Button className="stop-current" variant="ghost" disabled={creating} onClick={() => onStop(current)}>
                    Stop attempt
                  </Button>
                </>
              ) : (
                <Button className="primary" disabled={creating}
                  onClick={() => choose(daily, 'daily-' + today.toISOString().slice(0, 10))}>
                  {full ? 'Read brief' : 'Start challenge'} <ArrowRight />
                </Button>
              )}
              {featured && <ExerciseMeta problem={featured} />}
            </div>
          </div>
        </section>
      )}
      {full && !current && (
        <p role="status" className="capacity-notice">
          All workspaces are busy. You can read any brief while we check for an opening.
        </p>
      )}
      <section aria-label="Exercises" className="catalog-panel">
        <div className="catalog-toolbar">
          <h1>Practice library</h1>
          <div className="catalog-filters">
            <label className="catalog-search">
              <Search size={17} />
              <Input
                type="search"
                aria-label="Search exercises"
                placeholder="Search exercises"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label className="runtime-filter">
              <ListFilter size={17} />
              <NativeSelect
                aria-label="Filter by stack"
                value={runtime}
                onChange={(e) => setRuntime(e.target.value)}
              >
                <option value="">All stacks</option>
                {runtimes.map((r) => (
                  <option key={r} value={r}>
                    {runtimeName(r)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>
        </div>
        <div className="catalog-list" ref={catalogList}>
          {filtered.map(p => (
            <button
              className={'exercise-tile problem-' + p.id}
              key={p.id}
              disabled={creating}
              onClick={() => choose(p)}
            >
              <span className="exercise-cover">
                <ExerciseIcon id={p.id} />
                {topic(p.id)}
                <ArrowUpRight className="exercise-open" size={19} />
              </span>
              <span className="exercise-copy">
                <strong>{p.title}</strong>
                <span>{p.description}</span>
              </span>
              <ExerciseMeta problem={p} />
            </button>
          ))}
          {!filtered.length && (
            <div className="catalog-empty">
              <p>
                {catalog.problems.length
                  ? 'No exercises match those filters.'
                  : 'No validated exercises yet.'}
              </p>
              {catalog.problems.length > 0 && (
                <button
                  className="link-button"
                  onClick={() => {
                    setQuery('');
                    setRuntime('');
                  }}
                >
                  Clear filters <X size={13} />
                </button>
              )}
            </div>
          )}
        </div>
      </section>
      {showHistory && <aside className="recent-panel" id="history" tabIndex={-1} aria-labelledby="recent-attempts">
        <div className="section-title">
          <h2 id="recent-attempts">Recent attempts</h2>
        </div>
        {attempts.length ? (
          <div className="attempt-list">
            {attempts.map((a) => (
              <div className="attempt-row" key={a.id}>
                <button
                  className="attempt-entry"
                  title={`Created ${dateLabel(a.createdAt)}\nReplay seed ${a.seed}`}
                  onClick={() => onOpen(a.id)}
                >
                  <strong>{a.title}</strong>
                  <span className="attempt-detail">
                    <span>{stackNames.get(a.problemId) || a.problemId}</span>
                    <span className={'history-status history-status-' + a.status}>
                      {statusLabel(a.status)}
                    </span>
                  </span>
                </button>
                {canStopAttempt(a) && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="attempt-stop"
                    aria-label={'Stop attempt for ' + a.title}
                    disabled={creating}
                    onClick={() => onStop(a)}
                  >
                    Stop
                  </Button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="history-empty">
            Your saved interviews and results will appear here.
          </p>
        )}
        {catalog.attempts.length > 4 && (
          <button
            className="link-button history-toggle"
            onClick={() => setAllAttempts(!allAttempts)}
          >
            {allAttempts
              ? 'Show recent only'
              : 'View all attempts (' + catalog.attempts.length + ')'}
          </button>
        )}
      </aside>}
      {preview && (
        <Dialog title={preview.problem.title} onClose={() => setPreview(null)}>
          <div className="dialog-body brief-preview">
            <ExerciseMeta problem={preview.problem} />
            <TextMarkdown text={preview.problem.prompt!.replace(/^# [^\n]+\n+/, '')} />
          </div>
          <footer>
            <span role="status">{full ? 'Waiting for an open workspace…' : 'A workspace is available.'}</span>
            <Button className="primary" disabled={full || creating} onClick={() => {
              setPreview(null);
              onCreate(preview.problem.id, preview.seed);
            }}>
              Prepare workspace
            </Button>
          </footer>
        </Dialog>
      )}
    </main>
  );
}
