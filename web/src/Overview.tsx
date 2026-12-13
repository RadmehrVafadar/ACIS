import { Button } from '@/components/ui/button';
import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Clock3,
  Code,
  GitBranch,
  MessageSquare,
  ShieldCheck,
  SlidersHorizontal,
} from '@keyline-icons/react/duotone';
import { canStopAttempt, dateLabel, gradeLabel, runtimeName, statusLabel } from './model';
import type { Attempt } from './model';
import { Spinner, TestResults, TextMarkdown } from './ui';
import { ExerciseIcon } from './ExerciseIcon';
import { LibraryMark } from './LibraryMark';

function isCleanup(attempt: Attempt) {
  return attempt.completionReason === 'stopped' || attempt.completionReason === 'unstarted';
}

function dashboardCopy(attempt: Attempt) {
  switch (attempt.status) {
    case 'active':
      return {
        heading: 'Interview in progress',
        detail: 'Your timer is running. Pick up where you left off.',
        button: 'Resume interview',
      };
    case 'finalizing':
      return {
        heading: 'Submitting interview',
        detail: 'Your saved work is being graded.',
        button: 'Submitting',
      };
    case 'stopping':
      return { heading: 'Stopping attempt', detail: 'Closing the workspace.', button: 'Stopping' };
    case 'error': {
      const cleanup = isCleanup(attempt);
      return {
        heading: cleanup ? 'Workspace cleanup failed' : 'Workspace setup failed',
        detail: attempt.error || attempt.logs.at(-1),
        button: cleanup ? 'Retry cleanup' : 'Retry setup',
      };
    }
    default:
      return {
        heading: 'Before you begin',
        detail: attempt.beginBy
          ? `Begin by ${new Date(attempt.beginBy).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} to keep this workspace. Your interview timer starts when you select Begin.`
          : 'Your timer starts when you select Begin. You can leave and return to this attempt from the library.',
        button: attempt.status === 'ready' ? 'Begin' : 'Preparing workspace',
      };
  }
}

export function Dashboard({
  attempt,
  busy,
  onBegin,
  onSolve,
  onRetry,
  onStop,
  onSettings,
}: {
  attempt: Attempt;
  busy: boolean;
  onBegin: () => void;
  onSolve: () => void;
  onRetry: () => void;
  onStop: () => void;
  onSettings: () => void;
}) {
  const active = attempt.status === 'active',
    ready = attempt.status === 'ready',
    failed = attempt.status === 'error';
  const { heading, detail, button } = dashboardCopy(attempt);
  const logName = isCleanup(attempt)
    ? 'Cleanup log'
    : attempt.status === 'finalizing' ? 'Submission log' : 'Preparation log';
  return (
    <main className="page dashboard">
      <header className="attempt-intro skyline">
        <div className="metadata">
          <span><Code size={16} aria-hidden="true" /> {runtimeName(attempt.runtime)}</span>
          <span><Clock3 size={15} aria-hidden="true" /> {attempt.durationMinutes} min</span>
          <span><GitBranch size={15} aria-hidden="true" /> Seed {attempt.seed}</span>
        </div>
        <h1><ExerciseIcon id={attempt.problemId} /> {attempt.title}</h1>
        <p>{attempt.description}</p>
      </header>
      <div className="launch-layout">
        <section className="brief-document">
          <h2>
            <BookOpen size={19} /> Exercise brief
          </h2>
          <TextMarkdown text={attempt.prompt.replace(/^# [^\n]+\n+/, '')} />
        </section>
        <aside className="launch-panel">
          {attempt.status === 'preparing' && <LibraryMark />}
          <div className={'attempt-state state-' + attempt.status}>
            {statusLabel(attempt.status)}
          </div>
          <h2>{heading}</h2>
          <p>{detail}</p>
          <Button
            className="primary launch-button"
            disabled={busy || (!ready && !active && !failed)}
            onClick={active ? onSolve : failed ? onRetry : onBegin}
          >
            {button}
            {ready || active ? <ArrowRight size={16} /> : !failed && <Spinner />}
          </Button>
          {canStopAttempt(attempt) && (
            <Button variant="outline" className="secondary launch-stop" disabled={busy} onClick={onStop}>
              Stop attempt
            </Button>
          )}
          <button className="link-button launch-settings" onClick={onSettings}>
            <SlidersHorizontal size={14} aria-hidden="true" /> Assistant settings
          </button>
          {failed && (
            <span role="alert" className="notice danger">
              <CircleAlert size={16} /> Check the {logName.toLowerCase()}.
            </span>
          )}
        </aside>
      </div>
      {!active && !ready && (
        <section className="setup-log">
          <h2>{logName}</h2>
          <pre>{attempt.logs.slice(-12).join('\n') || 'Connecting to the local runtime…'}</pre>
        </section>
      )}
    </main>
  );
}

export function Review({
  attempt,
  onReplay,
  onLibrary,
  busy,
}: {
  attempt: Attempt;
  onReplay: () => void;
  onLibrary: () => void;
  busy: boolean;
}) {
  const stopped = attempt.status === 'stopped';
  const [tab, setTab] = useState<'results' | 'diff' | 'chat'>(stopped ? 'diff' : 'results');
  return (
    <main className="page review">
      <div className="page-intro">
        <div>
          <div className="breadcrumb">
            <button onClick={onLibrary}>Practice library</button>
            <ChevronRight size={13} />
            Attempt review
          </div>
          <h1>{attempt.title}</h1>
          <p className="review-metadata">
            <span>{runtimeName(attempt.runtime)}</span>
            <span>Seed {attempt.seed}</span>
            <span>{dateLabel(attempt.createdAt)}</span>
          </p>
        </div>
        <Button variant="outline" className="secondary" onClick={onReplay} disabled={busy}>
          <GitBranch size={16} />
          Replay this seed
        </Button>
      </div>
      <div className="review-summary">
        <div className="row-icon">
          {stopped ? <CircleStop size={24} /> : <ShieldCheck size={24} />}
        </div>
        <div>
          <h2>{stopped ? 'Attempt stopped' : 'Interview complete'}</h2>
          <p>
            {stopped
              ? attempt.completionReason === 'unstarted'
                ? 'The workspace was released before the interview started.'
                : 'You ended this attempt without a grade.'
              : attempt.completionReason === 'expired'
                ? 'The interview timer expired.'
                : 'Your submission has been saved.'}
            {typeof attempt.elapsedSeconds === 'number' && (
              <span>
                {' '}
                Elapsed time {Math.floor(attempt.elapsedSeconds / 60)} min{' '}
                {Math.floor(attempt.elapsedSeconds % 60)} sec.
              </span>
            )}
          </p>
        </div>
        {!stopped && <strong className="review-score">{gradeLabel(attempt.grade)}</strong>}
      </div>
      <nav className="inline-tabs" aria-label="Attempt review">
        {!stopped && (
          <button className={tab === 'results' ? 'selected' : ''} onClick={() => setTab('results')}>
            <Check size={15} />
            Results
          </button>
        )}
        <button className={tab === 'diff' ? 'selected' : ''} onClick={() => setTab('diff')}>
          <GitBranch size={15} />
          Code changes
        </button>
        <button className={tab === 'chat' ? 'selected' : ''} onClick={() => setTab('chat')}>
          <MessageSquare size={15} />
          Conversations
        </button>
      </nav>
      {tab === 'results' ? (
        <div className="review-columns">
          <section className="panel">
            {attempt.grade ? (
              <TestResults grade={attempt.grade} />
            ) : (
              <p>No test result was recorded for this submission.</p>
            )}
            {attempt.testStatus === 'error' && (
              <p className="notice danger">
                {attempt.error || attempt.logs.at(-1) || 'The grader could not finish.'}
              </p>
            )}
          </section>
          <section className="panel debrief">
            <h2>Instructor debrief</h2>
            <TextMarkdown
              text={attempt.review?.debrief || 'No debrief was supplied for this problem.'}
            />
          </section>
        </div>
      ) : tab === 'diff' ? (
        <section className="panel">
          <h2>{stopped ? 'Saved changes' : 'Submitted changes'}</h2>
          <pre className="diff">{attempt.review?.diff || 'No source changes.'}</pre>
        </section>
      ) : (
        <section className="panel">
          <h2>Assistant conversations</h2>
          {attempt.chats.length ? (
            attempt.chats.map((chat, i) => (
              <details className="output" key={chat.id}>
                <summary>Conversation {i + 1}</summary>
                {chat.messages.map((msg, j) => (
                  <article className="chat-message" key={j}>
                    <strong>{msg.role === 'user' ? 'You' : 'AI coach'}</strong>
                    <TextMarkdown text={msg.content} />
                  </article>
                ))}
              </details>
            ))
          ) : (
            <p className="quiet">No messages were sent during this interview.</p>
          )}
        </section>
      )}
    </main>
  );
}
