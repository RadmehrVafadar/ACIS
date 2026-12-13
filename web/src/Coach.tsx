import { Textarea } from '@/components/ui/textarea';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Clock3,
  History,
  MessageSquarePlus,
} from '@keyline-icons/react/duotone';
import { api, attemptPath, errorMessage } from './model';
import type { Attempt } from './model';
import { Dialog, IconButton, Spinner, TextMarkdown } from './ui';

export function Coach({
  attempt,
  refresh,
}: {
  attempt: Attempt;
  refresh: () => void;
}) {
  const [id, setId] = useState<string | null>(() => attempt.chats.at(-1)?.id ?? null);
  const [history, setHistory] = useState(false),
    [draft, setDraft] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [pending, setPending] = useState(''),
    [lastAnswer, setLastAnswer] = useState<{ id: string; question: string; answer: string } | null>(
      null,
    );
  const scroll = useRef<HTMLDivElement>(null);
  const current = attempt.chats.find((c) => c.id === id);
  const messages = [...(current?.messages || [])];
  if (lastAnswer?.id === id && messages.at(-1)?.content !== lastAnswer?.answer && lastAnswer) {
    messages.push(
      { role: 'user', content: lastAnswer.question },
      { role: 'assistant', content: lastAnswer.answer },
    );
  }
  if (pending && messages.at(-1)?.content !== pending)
    messages.push({ role: 'user', content: pending });
  useEffect(() => {
    const area = scroll.current;
    if (area) area.scrollTop = area.scrollHeight;
  }, [id, messages.length, busy]);
  async function send() {
    const question = draft.trim();
    if (!question || busy) return;
    setBusy(true);
    setPending(question);
    setDraft('');
    setError('');
    try {
      const response = await api<{ chatId: string; content: string }>(
        attemptPath(attempt.id) + '/chat',
        'POST',
        {
          chatId: id || undefined,
          message: question,
        },
      );
      setId(response.chatId);
      setLastAnswer({ id: response.chatId, question, answer: response.content });
      refresh();
    } catch (e) {
      setDraft(question);
      setError(errorMessage(e));
    } finally {
      setPending('');
      setBusy(false);
    }
  }
  return (
    <>
      <div className="conversation" ref={scroll}>
        {messages.length === 0 ? (
          <div className="coach-intro">
            <svg className="coach-cat" aria-hidden="true" viewBox="0 0 44 32" shapeRendering="crispEdges">
              <path fill="#9971ca" d="M8 5h4v2h3v3h3v1h8v-1h3V7h3V5h4v12h2v8h-2v2h-3v2H11v-2H8v-2H6v-8h2z" />
              <path fill="#dfc6f5" d="M8 4h4v2h3v3h3v1h8V9h3V6h3V4h4v12h2v8h-2v2h-4v1H12v-1H8v-2H6v-8h2z" />
              <path fill="#fff0db" d="M8 4h4v2h3v3h3v1h8V9h3V6h3V4h2v11h2v8h-3v2H12v-1H9v-2H8v-6h2V9H8z" />
              <path fill="#ffa4b1" d="M10 8h2v2h2v2h-2v2h-2zM32 8v6h-2v-2h-2v-2h2V8zM10 21h4v2h-4zM29 21h4v2h-4z" />
              <path className="cat-eyes" fill="#251830" d="M14 16h3v5h-3zM26 16h3v5h-3z" />
              <path fill="#6c4865" d="M21 20h2v2h-2zM19 22h2v1h-2zM23 22h2v1h-2z" />
              <path fill="#ffcb85" d="M3 2h1v2h2v1H4v2H3V5H1V4h2zM40 9h1v2h2v1h-2v2h-1v-2h-2v-1h2z" />
            </svg>
            <h2>AI coach</h2>
            <p>Fixed replies only.</p>
          </div>
        ) : (
          messages.map((msg, i) => (
            <article key={i} className={'chat-message ' + msg.role}>
              <strong>{msg.role === 'user' ? 'You' : 'AI Assistant'}</strong>
              <TextMarkdown text={msg.content} />
            </article>
          ))
        )}
        {busy && (
          <p className="thinking">
            <Spinner />
            Sending…
          </p>
        )}
      </div>
      {error && (
        <div className="coach-error" role="alert">
          {error}
        </div>
      )}
      <div className="composer-wrap">
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Textarea
            aria-label="Message the AI assistant"
            placeholder="Message…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            maxLength={6000}
          />
          <div className="compose-actions">
            <div className="chat-tools">
              <IconButton
                label="New chat"
                disabled={busy}
                onClick={() => {
                  setId(null);
                  setLastAnswer(null);
                  setDraft('');
                  setError('');
                }}
              >
                <MessageSquarePlus />
              </IconButton>
              <IconButton label="Chat history" onClick={() => setHistory(true)}>
                <History />
              </IconButton>
            </div>
            <button
              className="send"
              type="submit"
              title="Send message"
              aria-label="Send message"
              disabled={!draft.trim() || busy}
            >
              {busy ? <Spinner /> : <ArrowUp size={15} />}
            </button>
          </div>
        </form>
      </div>
      {history && (
        <Dialog title="Chat history" onClose={() => setHistory(false)}>
          <div className="dialog-body">
            {attempt.chats.length ? (
              attempt.chats.map((chat, i) => (
                <button
                  className="chat-choice"
                  key={chat.id}
                  disabled={busy}
                  onClick={() => {
                    setId(chat.id);
                    setHistory(false);
                    setLastAnswer(null);
                    setError('');
                  }}
                >
                  <Clock3 size={15} />
                  <span>{chat.messages[0]?.content || 'Conversation ' + (i + 1)}</span>
                  {chat.id === id && <Check size={14} />}
                </button>
              ))
            ) : (
              <p>No conversations yet.</p>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
