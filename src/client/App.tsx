import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { DeviceNotebook } from './notebook';
import { httpTransport, syncNotebook } from './sync';
import { shelves, type LocalNote, type Note, type Shelf } from '../shared/types';

function Glyph({ kind = 'sun', className = '' }: { kind?: string; className?: string }) {
  return (
    <svg
      className={`glyph ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'book' ? (
        <>
          <rect x="4" y="3" width="16" height="18" rx="2" />
          <path d="M8 3v18M12 8h5M12 12h4" />
        </>
      ) : kind === 'arrow' ? (
        <path d="M5 19 19 5M5 5h14v14" />
      ) : kind === 'sync' ? (
        <>
          <path d="M19 8a8 8 0 0 0-14-1M5 3v4h4M5 16a8 8 0 0 0 14 1m0 4v-4h-4" />
        </>
      ) : kind === 'plus' ? (
        <path d="M12 5v14M5 12h14" />
      ) : kind === 'check' ? (
        <path d="m5 12 4 4L19 6" />
      ) : kind === 'search' ? (
        <>
          <circle cx="10" cy="10" r="6" />
          <path d="m15 15 5 5" />
        </>
      ) : kind === 'offline' ? (
        <>
          <path d="m3 3 18 18M3 8a16 16 0 0 1 18 0M6 12a10 10 0 0 1 12 0M9 16a5 5 0 0 1 6 0" />
          <circle cx="12" cy="20" r=".5" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2" />
        </>
      )}
    </svg>
  );
}
const time = (value: string) =>
  value
    ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(
        new Date(value),
      )
    : 'Not yet';
const date = (value: string) =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value));
const empty = (): Note => ({
  id: crypto.randomUUID(),
  title: '',
  body: '',
  shelf: 'Everyday',
  deleted: false,
});

export default function App() {
  const device = useRef<DeviceNotebook | null>(null);
  const syncing = useRef(false);
  const mounted = useRef(true);
  const [ready, setReady] = useState(false);
  const [fatal, setFatal] = useState('');
  const [rows, setRows] = useState<LocalNote[]>([]);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Note | null>(null);
  const [draftVersion, setDraftVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState('All notes');
  const [query, setQuery] = useState('');
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [lastSync, setLastSync] = useState('');
  const [message, setMessage] = useState('');
  const [messageError, setMessageError] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);
  const [persistent, setPersistent] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const editorHeading = useRef<HTMLInputElement>(null);
  const current = rows.find((row) => row.note.id === selected);
  const pending = rows.filter((row) => row.pendingId).length;
  const conflicts = rows.filter((row) => row.conflict).length;
  const visible = rows
    .filter((row) => (filter === 'Deleted' ? row.note.deleted : !row.note.deleted || row.conflict))
    .filter(
      (row) =>
        filter === 'All notes' ||
        filter === 'Deleted' ||
        (filter === 'Needs review' ? row.conflict : row.note.shelf === filter),
    )
    .filter((row) =>
      `${row.note.title} ${row.note.body}`.toLowerCase().includes(query.toLowerCase()),
    );
  const tell = (text: string, isError = false) => {
    setMessage(text);
    setMessageError(isError);
  };
  const refresh = useCallback(async () => {
    if (!device.current) return;
    const [next, pause, sync] = await Promise.all([
      device.current.all(),
      device.current.paused(),
      device.current.lastSync(),
    ]);
    if (mounted.current) {
      setRows(next);
      setPaused(pause);
      setLastSync(sync);
    }
  }, []);
  const runSync = useCallback(async () => {
    const notebook = device.current;
    if (!notebook || syncing.current || (await notebook.paused())) return;
    syncing.current = true;
    setBusy(true);
    try {
      const work = async () => {
        if (!(await notebook.paused()))
          await syncNotebook(notebook, httpTransport(await notebook.key()));
      };
      if (navigator.locks)
        await navigator.locks.request('daymark-sync', { ifAvailable: true }, async (lock) => {
          if (lock) await work();
        });
      else await work();
      setSyncError('');
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : 'Sync is waiting for a connection.');
    } finally {
      syncing.current = false;
      setBusy(false);
      await refresh();
    }
  }, [refresh]);
  useEffect(() => {
    mounted.current = true;
    void DeviceNotebook.open()
      .then(async (notebook) => {
        if (!mounted.current) {
          notebook.close();
          return;
        }
        device.current = notebook;
        await refresh();
        setReady(true);
        void runSync();
      })
      .catch(() =>
        setFatal(
          'On-device storage is unavailable. Please allow site storage or use a normal browsing window. Daymark will not pretend it saved a note.',
        ),
      );
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      void navigator.serviceWorker.ready
        .then(() => setOfflineReady(true))
        .catch(() => setOfflineReady(false));
    }
    void navigator.storage?.persisted?.().then(setPersistent);
    const interval = window.setInterval(() => {
      void refresh().then(runSync);
    }, 7000);
    const reconnect = () => {
      void refresh().then(runSync);
    };
    window.addEventListener('online', reconnect);
    window.addEventListener('focus', reconnect);
    return () => {
      mounted.current = false;
      clearInterval(interval);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('focus', reconnect);
    };
  }, [refresh, runSync]);
  useEffect(() => {
    if (!selected && !dirty && rows.length)
      setSelected(rows.find((row) => !row.note.deleted)?.note.id ?? rows[0].note.id);
    if (current && !dirty) {
      setDraft(current.note);
      setDraftVersion(current.deviceVersion ?? 0);
    }
  }, [rows, selected, dirty, current]);
  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  function select(id: string) {
    if (dirty)
      return tell(
        'This draft is still on the page. Save it to your device or discard the draft before switching.',
        true,
      );
    setSelected(id);
    setDeleteOpen(false);
    setMessage('');
    document
      .getElementById('note-editor')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function newNote() {
    if (dirty) return tell('Save this draft first. One good thought at a time.', true);
    const note = empty();
    setSelected(note.id);
    setDraft(note);
    setDraftVersion(0);
    setDirty(true);
    setFilter('All notes');
    setQuery('');
    setDeleteOpen(false);
    window.setTimeout(() => {
      editorHeading.current?.focus();
      editorHeading.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 0);
  }
  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!draft || !device.current || saving) return;
    setSaving(true);
    try {
      await device.current.save(draft, draftVersion);
      setDirty(false);
      await refresh();
      tell(
        paused
          ? 'Saved on this device. The signal can take its time.'
          : 'Saved on this device. Next stop: sync.',
      );
      void runSync();
    } catch (error) {
      tell((error as Error).message, true);
      await refresh();
    } finally {
      setSaving(false);
    }
  }
  async function togglePause() {
    if (!device.current) return;
    const next = !paused;
    try {
      await device.current.pause(next);
      setPaused(next);
      tell(
        next
          ? 'Sync paused. New edits stay on this device. A request already in flight may finish.'
          : 'Sync resumed. Let’s catch everything up.',
      );
      if (!next) void runSync();
    } catch {
      tell('Could not save the sync setting. Try again.', true);
    }
  }
  async function resolve(choice: 'device' | 'server' | 'combine') {
    if (!device.current || !current || dirty)
      return tell('Save or discard your open draft before resolving these versions.', true);
    try {
      await device.current.resolve(
        current.note.id,
        choice,
        current.deviceVersion ?? 0,
        current.conflict?.version,
      );
      await refresh();
      tell(
        choice === 'server'
          ? 'The other device’s version is now your device copy.'
          : 'Your choice is saved on this device and queued for sync.',
      );
      void runSync();
    } catch (error) {
      tell((error as Error).message, true);
    }
  }
  async function remove() {
    if (!device.current || !current) return;
    try {
      await device.current.remove(current.note.id, current.deviceVersion ?? 0);
      setDirty(false);
      setSelected('');
      setDraft(null);
      setDeleteOpen(false);
      await refresh();
      tell('Note removed from the notebook. Synced notes remain in Deleted and can be restored.');
      void runSync();
    } catch {
      tell('Could not save that deletion. The note has not been removed.', true);
    }
  }
  async function otherDevice() {
    if (!device.current || !current?.base) return;
    setDemoBusy(true);
    try {
      const remote = httpTransport(await device.current.key());
      await remote.otherDevice(current.note.id, current.base.version);
      tell(
        'The simulated other device saved a real server edit. Resume sync to compare the two versions.',
      );
    } catch (error) {
      tell((error as Error).message, true);
    } finally {
      setDemoBusy(false);
    }
  }
  async function exportNotes() {
    if (!device.current) return;
    const data = {
      app: 'Daymark',
      exportedAt: new Date().toISOString(),
      notes: await device.current.all(),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'daymark-notes.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    tell(
      'Your saved notes are exported as plain text JSON. Keep that file somewhere safe. Unsaved drafts are not included.',
    );
  }
  return (
    <>
      <a className="skip" href="#notebook">
        Skip to your notebook
      </a>
      <header className="topbar wrap">
        <a className="brand" href="#">
          <Glyph kind="book" />
          daymark<span>✳</span>
        </a>
        <span className="edition">A LITTLE ROOM FOR YOUR THOUGHTS</span>
        <a className="text-link" href="#notebook">
          Open notebook <Glyph kind="arrow" />
        </a>
      </header>
      <main className="wrap">
        <section className="hero" aria-labelledby="hero-heading">
          <div className="hero-copy">
            <div className="eyebrow">
              SIRBRIANS FORGE <span>/</span> FIELD EDITION № 012
            </div>
            <h1 id="hero-heading">
              Good ideas
              <br />
              <em>travel.</em>
              <span className="hero-spark">✳</span>
            </h1>
            <p>
              Between train stops. After the last song.
              <br />
              Whenever life leaves a little margin.
            </p>
            <a href="#notebook" className="hero-link">
              Put a thought down <Glyph kind="arrow" />
            </a>
          </div>
          <div className="hero-art" aria-hidden="true">
            <span className="art-caption">FOR THE BITS YOU WANT TO KEEP.</span>
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            <div className="pocket-book">
              <div className="book-band" />
              <span className="book-edition">DAYMARK / POCKET SERIES</span>
              <div className="book-label">
                <Glyph kind="sun" />
                <strong>
                  A place
                  <br />
                  to begin.
                </strong>
                <span>NOTES, NOTIFICATIONS OFF.</span>
              </div>
              <span className="book-bottom">TAKE THE LONG WAY HOME. ↗</span>
              <div className="bookmark" />
            </div>
            <div className="pencil" />
            <div className="round-stamp">
              MADE FOR
              <br />
              <strong>OFFLINE</strong>
              <br />
              MOMENTS
            </div>
            <span className="art-foot">No signal? Still a good thought.</span>
          </div>
        </section>
        <div className="promise-strip">
          <span>
            <i />
            DEVICE FIRST
          </span>
          <span>
            <Glyph kind="sync" />
            SYNC WHEN YOU CAN
          </span>
          <span>
            <Glyph kind="book" />
            NOTHING QUIETLY OVERWRITTEN
          </span>
        </div>
        <section className="workspace" id="notebook" aria-labelledby="workspace-title">
          <div className="workspace-top">
            <div>
              <div className="eyebrow">YOUR EVERYDAY CARRY</div>
              <h2 id="workspace-title">
                The pocket notebook<span>.</span>
              </h2>
            </div>
            <div
              className={`connection ${paused || syncError || conflicts || pending ? 'waiting' : ''}`}
            >
              <i className={busy ? 'pulse' : ''} />
              <span>
                {paused
                  ? 'Sync paused'
                  : busy
                    ? 'Catching up'
                    : syncError
                      ? 'Sync waiting'
                      : conflicts
                        ? 'Needs review'
                        : pending
                          ? 'Sync queued'
                          : lastSync
                            ? 'All caught up'
                            : 'Getting settled'}
                <small>
                  {paused
                    ? 'ON-DEVICE SAVES STILL WORK'
                    : lastSync
                      ? `LAST SYNC ${time(lastSync)}`
                      : 'YOUR DEVICE IS THE FIRST STOP'}
                </small>
              </span>
            </div>
          </div>
          {fatal && (
            <div className="notice error" role="alert">
              {fatal}
            </div>
          )}
          {message && (
            <div
              className={`notice ${messageError ? 'error' : ''}`}
              role={messageError ? 'alert' : 'status'}
            >
              <span>{message}</span>
              <button aria-label="Dismiss message" onClick={() => setMessage('')}>
                ×
              </button>
            </div>
          )}
          <div className="notebook-layout">
            <aside className="shelves" aria-label="Notebook shelves">
              <span className="eyebrow">ON THE SHELF</span>
              <div className="shelf-buttons">
                {['All notes', ...shelves, 'Needs review', 'Deleted'].map((item, index) => (
                  <button
                    key={item}
                    className={filter === item ? 'active' : ''}
                    aria-pressed={filter === item}
                    onClick={() => setFilter(item)}
                  >
                    <span>{index === 0 ? '▤' : index === 5 ? '◈' : index === 6 ? '⌑' : '·'}</span>
                    {item}
                    {item === 'All notes' && (
                      <b>{rows.filter((row) => !row.note.deleted).length}</b>
                    )}
                    {item === 'Needs review' && conflicts > 0 && <b>{conflicts}</b>}
                  </button>
                ))}
              </div>
              <div className="margin-note">
                <Glyph kind="sun" />
                <p>
                  You don’t need a<br />
                  big idea.
                  <br />
                  <em>Just a place for it.</em>
                </p>
              </div>
              <button className="export-link" onClick={() => void exportNotes()} disabled={!ready}>
                Export saved notes <Glyph kind="arrow" />
              </button>
            </aside>
            <div className="note-list">
              <div className="list-header">
                <span className="eyebrow">
                  {filter} / {visible.length.toString().padStart(2, '0')}
                </span>
                <button
                  className="add-note"
                  onClick={newNote}
                  disabled={!ready}
                  aria-label="Write a new note"
                >
                  <Glyph kind="plus" />
                </button>
              </div>
              <label className="search">
                <Glyph kind="search" />
                <input
                  aria-label="Find a note"
                  placeholder="Find a little something…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="note-cards">
                {visible.map((row) => (
                  <button
                    className={`note-card ${selected === row.note.id ? 'selected' : ''}`}
                    key={row.note.id}
                    onClick={() => select(row.note.id)}
                    aria-pressed={selected === row.note.id}
                  >
                    <div className="card-meta">
                      <span>{row.note.shelf}</span>
                      <span>{date(row.savedAt)}</span>
                    </div>
                    <h3>{row.note.title}</h3>
                    <p>
                      {row.note.deleted
                        ? 'A deleted note, kept as a sync tombstone.'
                        : row.note.body || 'A little space, waiting for a thought.'}
                    </p>
                    <span
                      className={`note-status ${row.conflict ? 'review' : row.pendingId ? 'queued' : ''}`}
                    >
                      <i />
                      {row.conflict
                        ? 'Two versions. Your call.'
                        : row.pendingId
                          ? 'Saved here · sync queued'
                          : 'Saved here + synced'}
                    </span>
                  </button>
                ))}
                {!visible.length && (
                  <div className="empty-list">
                    <Glyph kind="book" />
                    <p>
                      {ready
                        ? query
                          ? 'Nothing here by that name.'
                          : 'A little room for something new.'
                        : 'Opening your notebook…'}
                    </p>
                    {ready && !query && (
                      <button className="text-link" onClick={newNote}>
                        Write the first note ↗
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="editor" id="note-editor">
              {draft ? (
                <>
                  <div className="editor-meta">
                    <span className="eyebrow">
                      {current?.conflict ? 'TWO THOUGHTS, ONE PAGE' : 'LEAVE A LITTLE MARK'}
                    </span>
                    <span className={`save-state ${dirty ? 'unsaved' : ''}`}>
                      {dirty
                        ? 'Draft · not saved yet'
                        : current?.pendingId
                          ? 'Saved on this device'
                          : 'Saved + synced'}
                      <Glyph kind={dirty ? 'sun' : 'check'} />
                    </span>
                  </div>
                  {current?.conflict && (
                    <div
                      className="conflict-box"
                      role="region"
                      aria-label="Review conflicting note versions"
                    >
                      <div className="eyebrow">NO SILENT OVERWRITES</div>
                      <h3>Two versions. Both kept.</h3>
                      <p>
                        Another device changed this note. Nothing gets replaced until you choose.
                      </p>
                      <div className="versions">
                        {[
                          { name: 'Last shared', item: current.base },
                          {
                            name: 'This device',
                            item: { note: current.note, version: current.base?.version ?? 0 },
                          },
                          { name: 'Other device', item: current.conflict },
                        ].map(({ name, item }) => (
                          <div key={name}>
                            <h4>
                              {name}
                              <span>v{item?.version ?? 0}</span>
                            </h4>
                            <strong>{item?.note.title ?? 'New note'}</strong>
                            <p>
                              {item?.note.deleted
                                ? '[Deleted on this device]'
                                : (item?.note.body ?? 'Not previously synced.')}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="resolve-actions">
                        <button onClick={() => void resolve('device')} disabled={dirty}>
                          Keep this device
                        </button>
                        <button onClick={() => void resolve('server')} disabled={dirty}>
                          Use other device
                        </button>
                        <button
                          onClick={() => void resolve('combine')}
                          disabled={dirty || current.note.deleted || current.conflict.note.deleted}
                        >
                          Combine both ↓
                        </button>
                      </div>
                      <small>
                        Combine keeps your title and shelf, then appends the other body. Your choice
                        still passes a server version check.
                      </small>
                    </div>
                  )}
                  {draft.deleted ? (
                    <div className="deleted-note">
                      <Glyph kind="book" />
                      <h3>A page put aside.</h3>
                      <p>{draft.title}</p>
                      <p>
                        This deletion stays in the sync history so an older device cannot quietly
                        bring the note back.
                      </p>
                      <button
                        className="primary"
                        onClick={async () => {
                          if (device.current) {
                            try {
                              await device.current.save({ ...draft, deleted: false }, draftVersion);
                              await refresh();
                              void runSync();
                              tell('Restoration saved on this device.');
                            } catch (error) {
                              tell((error as Error).message, true);
                            }
                          }
                        }}
                      >
                        Restore note <Glyph kind="plus" />
                      </button>
                    </div>
                  ) : (
                    <form
                      onSubmit={save}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                          event.preventDefault();
                          void save();
                        }
                      }}
                    >
                      <label className="sr-only" htmlFor="note-title">
                        Note title
                      </label>
                      <input
                        ref={editorHeading}
                        id="note-title"
                        className="title-input"
                        placeholder="A thought worth keeping…"
                        maxLength={100}
                        required
                        value={draft.title}
                        onChange={(e) => {
                          setDraft({ ...draft, title: e.target.value });
                          setDirty(true);
                        }}
                      />
                      <label className="shelf-select">
                        FILE UNDER
                        <select
                          value={draft.shelf}
                          onChange={(e) => {
                            setDraft({ ...draft, shelf: e.target.value as Shelf });
                            setDirty(true);
                          }}
                        >
                          {shelves.map((shelf) => (
                            <option key={shelf}>{shelf}</option>
                          ))}
                        </select>
                        <span>↙</span>
                      </label>
                      <label className="sr-only" htmlFor="note-body">
                        Your note
                      </label>
                      <textarea
                        id="note-body"
                        placeholder="Start wherever you are."
                        maxLength={10000}
                        value={draft.body}
                        onChange={(e) => {
                          setDraft({ ...draft, body: e.target.value });
                          setDirty(true);
                        }}
                      />
                      <div className="editor-footer">
                        <span>
                          {draft.body.length.toLocaleString()} / 10,000
                          <span className="keyboard-hint">⌘ / CTRL + ENTER TO SAVE</span>
                        </span>
                        <button type="submit" className="primary" disabled={!dirty || saving}>
                          {saving ? 'Saving…' : dirty ? 'Save to device' : 'Saved on device'}
                          <Glyph kind={dirty ? 'arrow' : 'check'} />
                        </button>
                      </div>
                    </form>
                  )}
                  <div className="note-tools">
                    {dirty && current && draftVersion !== (current.deviceVersion ?? 0) && (
                      <button
                        onClick={async () => {
                          if (!device.current || !draft) return;
                          try {
                            const copy = { ...draft, id: crypto.randomUUID(), deleted: false };
                            await device.current.save(copy, 0);
                            setDirty(false);
                            setSelected(copy.id);
                            await refresh();
                            tell(
                              'Your draft is saved as a separate note. The other tab’s version is untouched.',
                            );
                            void runSync();
                          } catch (error) {
                            tell((error as Error).message, true);
                          }
                        }}
                      >
                        Keep draft as a separate note
                      </button>
                    )}
                    {dirty && (
                      <button
                        onClick={() => {
                          setDirty(false);
                          if (current) setDraft(current.note);
                          else {
                            setDraft(null);
                            setSelected('');
                          }
                          tell('Unsaved draft discarded. Saved notes are unchanged.');
                        }}
                      >
                        Discard draft
                      </button>
                    )}
                    {current && !current.note.deleted && !dirty && (
                      <button onClick={() => setDeleteOpen(!deleteOpen)}>
                        Put this note aside
                      </button>
                    )}
                    <span>YOUR WORDS STAY YOUR WORDS.</span>
                  </div>
                  {deleteOpen && (
                    <div className="delete-confirm" role="group" aria-label="Confirm note deletion">
                      <p>
                        Put this note in Deleted? Unsynced new notes are removed from this device.
                      </p>
                      <button onClick={() => void remove()}>Yes, put it aside</button>
                      <button onClick={() => setDeleteOpen(false)}>Keep it here</button>
                    </div>
                  )}
                </>
              ) : (
                <div className="empty-editor">
                  <Glyph kind="book" />
                  <h3>
                    A fresh page
                    <br />
                    <em>is a good place.</em>
                  </h3>
                  <p>Pick a note or start a new one.</p>
                  <button className="primary" onClick={newNote} disabled={!ready}>
                    Write something <Glyph kind="plus" />
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="sync-shelf">
            <div className="sync-summary">
              <Glyph kind={paused ? 'offline' : 'sync'} />
              <div>
                <h3>
                  {conflicts
                    ? `${conflicts} note${conflicts === 1 ? ' needs' : 's need'} your call.`
                    : pending
                      ? `${pending} little thought${pending === 1 ? '' : 's'} waiting to travel.`
                      : 'A place here. A copy there.'}
                </h3>
                <p>
                  {paused
                    ? 'Sync is paused, not your notebook.'
                    : syncError
                      ? 'The server can wait. Saved device copies stay available.'
                      : 'Saved to IndexedDB first. Sent to the server when you reconnect.'}
                </p>
              </div>
            </div>
            <div className="sync-actions">
              <button
                className="secondary"
                onClick={() => void togglePause()}
                disabled={!ready}
                aria-pressed={paused}
              >
                {paused ? 'Resume sync' : 'Pause sync'}
                <Glyph kind={paused ? 'sync' : 'offline'} />
              </button>
              <button
                className="sync-now"
                onClick={() => void runSync()}
                disabled={!ready || paused || busy}
                aria-label="Sync now"
              >
                <Glyph kind="sync" />
              </button>
            </div>
          </div>
          {syncError && (
            <p className="sync-error" role="status">
              Sync is waiting: {syncError}
            </p>
          )}
          <details className="field-test">
            <summary>
              Take it off the happy path <span>A SMALL, HONEST FIELD TEST ↗</span>
            </summary>
            <div className="field-test-body">
              <div>
                <h3>Two devices. One thought.</h3>
                <ol>
                  <li>Pause sync. Edit a synced note and save it to this device.</li>
                  <li>Use the button here to save a different edit on the server.</li>
                  <li>Resume sync. Review both versions and decide what stays.</li>
                </ol>
                <p>
                  The button simulates a second device with a real server write. It deliberately
                  bypasses the sync pause and needs a connection.
                </p>
                <button
                  className="secondary"
                  onClick={() => void otherDevice()}
                  disabled={
                    !paused ||
                    !current?.base ||
                    !!current?.conflict ||
                    current?.note.deleted ||
                    demoBusy ||
                    dirty
                  }
                >
                  {demoBusy ? 'Other device is writing…' : 'Edit on another device'}
                  <Glyph kind="arrow" />
                </button>
              </div>
              <div className="device-details">
                <h3>What this browser is keeping</h3>
                <dl>
                  <div>
                    <dt>Saved note storage</dt>
                    <dd>{ready ? 'IndexedDB · ready' : 'Opening'}</dd>
                  </div>
                  <div>
                    <dt>Offline app shell</dt>
                    <dd>
                      {offlineReady
                        ? 'Cached and ready'
                        : import.meta.env.DEV
                          ? 'Available in built app'
                          : 'Preparing / unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt>Storage retention</dt>
                    <dd>{persistent ? 'Persistence granted' : 'Browser managed'}</dd>
                  </div>
                </dl>
                <button
                  className="text-link"
                  onClick={async () => {
                    const granted = await navigator.storage?.persist?.();
                    setPersistent(!!granted);
                    tell(
                      granted
                        ? 'The browser granted persistent storage. Export backups are still a good idea.'
                        : 'The browser did not grant persistence. Notes still work, but site data can be evicted. Keep exports.',
                    );
                  }}
                >
                  Request storage persistence ↗
                </button>
                <button className="text-link" onClick={() => void exportNotes()} disabled={!ready}>
                  Download a notebook copy ↗
                </button>
                <p>
                  Open once online before going offline. Sync runs while the app is open, not
                  magically in the background. Clearing site data removes this device’s notes and
                  notebook key.
                </p>
              </div>
            </div>
          </details>
        </section>
        <section className="closing">
          <span className="eyebrow">A NOTE ON THE NOTEBOOK</span>
          <h2>
            A little less connected.
            <br />
            <em>A little more present.</em>
          </h2>
          <p>
            Built for the moments between everything else.
            <br />
            The software can catch up. Your thought shouldn’t have to wait.
          </p>
          <Glyph kind="sun" />
        </section>
      </main>
      <footer className="wrap">
        <a className="brand" href="#">
          <Glyph kind="book" />
          daymark<span>✳</span>
        </a>
        <p>A PUBLIC REFERENCE APP. NOT A PRIVATE VAULT.</p>
        <a href="https://www.brianbuitrago.com/" className="text-link">
          Made by Brian Buitrago <Glyph kind="arrow" />
        </a>
      </footer>
    </>
  );
}
