'use client';

import { ArrowUp, BookMarked, History, RefreshCw, Square, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { IconButton } from '@/components/ui/button';
import { DropdownMenu } from '@/components/ui/menu';
import { HOSTED_ASSISTANT_URL } from '@/config/constants';
import { PROMPT_TEMPLATES } from '@/config/prompt-templates';
import { cn } from '@/lib/utils';
import { useChatStore } from '@/stores/chat-store';
import { useUIStore } from '@/stores/ui-store';
import type { ChatMessage } from '@/types/chat';

const EXAMPLES = [
  'Create a medieval kingdom',
  'Sunset lighting',
  'Make all roads 25% wider',
  'How many buildings are there?',
];

/** Which model answers, and a way to look again. */
function Connection() {
  const status = useChatStore((s) => s.status);
  const hosted = useChatStore((s) => s.endpoint) === HOSTED_ASSISTANT_URL;
  const { checkStatus } = useChatStore.getState();
  const model = useUIStore((s) => s.ollamaModel);
  const [checking, setChecking] = useState(false);

  const [text, detail] = {
    online: [
      model,
      hosted ? 'Answered by the hosted assistant' : 'Answered by Ollama on your machine',
    ],
    offline: [
      'Working offline',
      `Common requests still work. For everything else, start Ollama with: ollama run ${model}`,
    ],
    'model-missing': [
      hosted ? 'Model unavailable' : 'Model not installed',
      hosted
        ? `The hosted assistant does not offer “${model}”. Choose another in Settings.`
        : `Ollama is running without this model. Install it with: ollama run ${model}`,
    ],
    unknown: ['Connecting', 'Looking for a model'],
  }[status];

  return (
    <button
      type="button"
      title={detail}
      disabled={checking}
      onClick={async () => {
        setChecking(true);
        await checkStatus();
        setChecking(false);
      }}
      className="flex min-w-0 items-center gap-2 rounded px-1.5 py-1 text-xs text-ink-muted hover:bg-raised hover:text-ink"
    >
      <span
        aria-hidden
        className={cn(
          'h-1.5 w-1.5 shrink-0',
          status === 'online' ? 'bg-ok' : status === 'unknown' ? 'bg-ink-faint' : 'bg-warn',
        )}
      />
      <span className="truncate">{checking ? 'Checking' : text}</span>
      <RefreshCw size={11} className="shrink-0 text-ink-faint" aria-label="Check again" />
    </button>
  );
}

function Message({ msg }: { msg: ChatMessage }) {
  const { toggleFavorite } = useChatStore.getState();
  const saved = useChatStore((s) => s.saved.some((p) => p.text === msg.content && p.favorite));
  const isUser = msg.role === 'user';

  if (isUser)
    return (
      <div className="group flex items-start gap-1 border-l-2 border-line-strong pl-3 pr-1">
        <p className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words text-sm font-medium leading-5 text-ink">
          {msg.content}
        </p>
        <button
          type="button"
          onClick={() => toggleFavorite(msg.content)}
          aria-pressed={saved}
          aria-label={saved ? 'Remove from saved requests' : 'Save this request'}
          title={saved ? 'Remove from saved requests' : 'Save this request'}
          className={cn(
            'rounded p-1 transition-opacity',
            saved
              ? 'text-accent-ink'
              : 'text-ink-faint opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100',
          )}
        >
          <Star size={12} fill={saved ? 'currentColor' : 'none'} />
        </button>
      </div>
    );

  return (
    <div className="pl-3">
      <p className="select-text whitespace-pre-wrap break-words text-sm leading-5 text-ink-muted">
        {msg.content || (msg.streaming ? 'Thinking' : '')}
        {msg.streaming && (
          <span className="ml-1 inline-block h-3 w-1 animate-pulse bg-accent align-[-1px]" />
        )}
      </p>
      {!!msg.applied?.length && (
        <ul className="mt-1.5 space-y-0.5 text-xs text-ok">
          {msg.applied.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      )}
      {msg.offline && <p className="mt-1 text-xs text-ink-faint">Understood without a model</p>}
    </div>
  );
}

export function Assistant() {
  const messages = useChatStore((s) => s.messages);
  const sending = useChatStore((s) => s.sending);
  const history = useChatStore((s) => s.history);
  const saved = useChatStore((s) => s.saved);
  const { send, stop, clear, checkStatus } = useChatStore.getState();

  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const favorites = useMemo(() => saved.filter((s) => s.favorite).slice(0, 6), [saved]);

  const submit = () => {
    const text = input.trim();
    if (!text || sending) return;
    setInput('');
    void send(text);
  };
  const write = (text: string) => {
    setInput(text);
    // Menus hand focus back to their button first.
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line pl-2.5 pr-1.5">
        <Connection />
        <IconButton
          label="Clear conversation"
          size="icon-sm"
          side="left"
          onClick={clear}
          disabled={messages.length === 0 || sending}
        >
          <Trash2 size={14} />
        </IconButton>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-3" aria-live="polite">
        {messages.length === 0 ? (
          <div>
            <p className="text-sm text-ink-muted">
              Say what should change, or ask about the world. Each request is one step you can undo.
            </p>
            <ul className="mt-3 border-t border-line">
              {EXAMPLES.map((text) => (
                <li key={text} className="border-b border-line">
                  <button
                    type="button"
                    onClick={() => void send(text)}
                    className="w-full py-2 text-left text-sm text-ink hover:text-accent-ink"
                  >
                    {text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="space-y-4">
            {messages.map((m) => (
              <Message key={m.id} msg={m} />
            ))}
          </div>
        )}
      </div>

      {favorites.length > 0 && (
        <div className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-line px-3 py-2">
          {favorites.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => write(f.text)}
              title={f.text}
              className="max-w-[180px] shrink-0 truncate rounded border border-line-strong px-2 py-1 text-xs text-ink-muted hover:bg-raised hover:text-ink"
            >
              {f.text}
            </button>
          ))}
        </div>
      )}

      <div className="shrink-0 border-t border-line p-3">
        <div className="rounded border border-line-strong bg-raised focus-within:border-ink-faint">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={Math.min(5, Math.max(2, input.split('\n').length))}
            placeholder="Make it sunset, add more trees"
            aria-label="Request for the assistant"
            className="block w-full resize-none bg-transparent px-2.5 pt-2 text-sm leading-5 text-ink outline-none placeholder:text-ink-faint"
          />
          <div className="flex items-center px-1 pb-1">
            <DropdownMenu
              align="left"
              width={260}
              trigger={({ toggle, open, ref }) => (
                <IconButton
                  ref={ref}
                  label="Example requests"
                  size="icon-sm"
                  side="top"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={toggle}
                >
                  <BookMarked size={14} />
                </IconButton>
              )}
              items={PROMPT_TEMPLATES.flatMap((t, i) => [
                ...(i > 0 && PROMPT_TEMPLATES[i - 1].category !== t.category
                  ? ['separator' as const]
                  : []),
                { label: t.label, hint: t.category, onClick: () => write(t.text) },
              ])}
            />
            <DropdownMenu
              align="left"
              width={280}
              trigger={({ toggle, open, ref }) => (
                <IconButton
                  ref={ref}
                  label="Earlier requests"
                  size="icon-sm"
                  side="top"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={toggle}
                  disabled={history.length === 0}
                >
                  <History size={14} />
                </IconButton>
              )}
              items={history.slice(0, 12).map((h) => ({ label: h, onClick: () => write(h) }))}
            />
            <span className="flex-1" />
            {sending ? (
              <IconButton label="Stop" size="icon-sm" side="top" variant="default" onClick={stop}>
                <Square size={11} />
              </IconButton>
            ) : (
              <IconButton
                label="Send"
                shortcut="Enter"
                size="icon-sm"
                side="top"
                variant="primary"
                onClick={submit}
                disabled={!input.trim()}
              >
                <ArrowUp size={15} />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
