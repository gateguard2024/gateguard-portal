'use client';
import React, { useState, useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Plus, Calendar, X, Clock, MapPin, Pencil, Trash2 } from 'lucide-react';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { ChevronDown } = require('lucide-react') as any;
// --- Data Contracts & Types ---
type CalCategory = 'jobs' | 'sales' | 'todos' | 'google';
type CalEvent = {
  id: string;
  title: string;
  start: string;          // ISO
  end?: string | null;    // ISO
  all_day?: boolean;
  category: CalCategory;
  location?: string | null;
  href?: string | null;
  type?: string;
};
// Map the API's event `type` → calendar category.
const TYPE_TO_CAT: Record<string, CalCategory> = {
  nexus_event: 'jobs',
  work_order: 'jobs',
  work_order_phase: 'jobs',
  pm_schedule: 'jobs',
  todo: 'todos',
  tracker_task: 'todos',
  crm_activity: 'sales',
  property_event: 'sales',
  gcal: 'google',
};
// --- Real API (GET ?year&month&scope → {events:[{id,type,title,date,time,...}]}) ---
const loadEvents = async (startISO: string, _endISO: string, scope: 'me' | 'team'): Promise<CalEvent[]> => {
  try {
    const d = new Date(startISO);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const res = await fetch(`/api/calendar/events?year=${year}&month=${month}&scope=${scope}`, { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      const list = Array.isArray(json.events) ? json.events : Array.isArray(json) ? json : [];
      return list.map((ev: any): CalEvent => {
        const time: string | null = ev.time && ev.time !== '' ? ev.time : null;
        const date: string = ev.date ?? (ev.start_time ? String(ev.start_time).split('T')[0] : '');
        return {
          id: String(ev.id),
          title: ev.title ?? 'Event',
          start: ev.start ?? `${date}T${time ?? '00:00'}:00`,
          end: ev.end ?? ev.end_time ?? null,
          all_day: ev.all_day ?? !time,
          category: ev.category ?? TYPE_TO_CAT[ev.type] ?? 'todos',
          location: ev.location ?? null,
          href: ev.href ?? ev.link ?? null,
          type: ev.type ?? undefined,
        };
      });
    }
  } catch {
    /* fall through to preview */
  }
  return process.env.NODE_ENV === 'development' ? mockEvents(startISO) : [];
};
const mockEvents = (startISO: string): CalEvent[] => {
  const b = new Date(startISO); const y = b.getFullYear(); const m = b.getMonth();
  return [
    { id: 'e1', title: 'Install at Avalon', start: new Date(y, m, 14, 9, 0).toISOString(), end: new Date(y, m, 14, 11, 0).toISOString(), category: 'jobs', location: '123 Avalon Heights' },
    { id: 'e3', title: 'Quote Review - Beacon', start: new Date(y, m, 16, 14, 0).toISOString(), category: 'sales' },
    { id: 'e4', title: 'Order parts for Kim Plaza', start: new Date(y, m, 14, 0, 0).toISOString(), all_day: true, category: 'todos' },
  ];
};
const createEvent = async (form: Partial<CalEvent> & { scope: 'me' | 'team' }): Promise<CalEvent> => {
  const category: CalCategory = form.category || 'jobs';
  try {
    // Route the create by the chosen category — the type the user picked must
    // decide where it's saved, not always the work-order/calendar endpoint.
    if (category === 'todos') {
      // To-Do → /api/todos (shows on the calendar via the To-Dos source).
      const dueDate = form.start ? String(form.start).split('T')[0] : undefined;
      const res = await fetch('/api/todos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: form.title, due_date: dueDate ?? null }),
      });
      if (res.ok) {
        const json = await res.json();
        const t = json.todo ?? json.record ?? json;
        return {
          id: String(t?.id ?? `td-${Date.now()}`),
          title: (t?.title as string) ?? form.title ?? 'New To-Do',
          start: (t?.due_date ? `${String(t.due_date).split('T')[0]}T00:00:00` : form.start) ?? new Date().toISOString(),
          end: null,
          all_day: true,
          category: 'todos',
          location: form.location,
          href: '/todos',
        };
      }
    } else if (category === 'google') {
      // Google → save locally first, then push to Google Calendar (best-effort).
      const res = await fetch('/api/calendar/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: form.title, start: form.start, end: form.end, all_day: form.all_day, location: form.location }),
      });
      // The server puts it on Google Calendar right away (no extra full sync — that could double it).
      if (res.ok) {
        const json = await res.json();
        if (json.event) return { ...(json.event as CalEvent), category: 'google' };
      }
    } else {
      // event / sales → local calendar_events (source of truth).
      const res = await fetch('/api/calendar/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: form.title, start: form.start, end: form.end, all_day: form.all_day, location: form.location }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.event) return { ...(json.event as CalEvent), category };
      }
    }
  } catch {
    /* fall through to local */
  }
  return {
    id: `e-${Date.now()}`,
    title: form.title || 'New Event',
    start: form.start || new Date().toISOString(),
    end: form.end,
    all_day: form.all_day,
    category,
    location: form.location,
    href: null,
  };
};
// --- Theme & Styles ---
const textPrimary = { color: '#1D1D1F' };
const textSecondary = { color: '#6E6E73' };
const glassBg = { backgroundColor: '#FFFFFF', border: '1px solid rgba(0,0,0,0.08)' };
const CATEGORIES: Record<CalCategory, { label: string; color: string }> = {
  jobs: { label: 'Jobs', color: '#34D399' },
  sales: { label: 'Sales', color: '#0071E3' },
  todos: { label: 'To-Dos', color: '#94a3b8' },
  google: { label: 'Google', color: '#FBBF24' }
};
// --- Helpers ---
const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
const getFirstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();
const formatTime = (iso?: string | null, allDay?: boolean) => {
  if (allDay) return 'All day';
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};
// ── "Needs a date": open tasks and jobs that are late or have no date ──────────
type NeedItem = { id: string; kind: 'todo' | 'job'; title: string; sub?: string | null; due: string | null; late: boolean; rawStatus?: string };
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const CLOSED_JOB = /^(completed|closed|cancel+ed|done|invoiced)$/i;
const loadNeeds = async (scope: 'me' | 'team'): Promise<NeedItem[]> => {
  const today = ymdLocal(new Date());
  const [t, j] = await Promise.all([
    fetch(`/api/todos?view=${scope === 'team' ? 'team' : 'mine'}&status=open,in_progress,waiting&limit=300`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})),
    fetch('/api/dispatch', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  const out: NeedItem[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const x of ((t as any).todos ?? []) as any[]) {
    const due = x.due_date ? String(x.due_date).slice(0, 10) : null;
    if (!due || due < today) out.push({ id: x.id, kind: 'todo', title: x.title || 'Task', sub: x.linked_label ?? null, due, late: !!due });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const x of ((j as any).jobs ?? []) as any[]) {
    if (CLOSED_JOB.test(String(x.rawStatus ?? ''))) continue;
    const raw = x.eta && x.eta !== 'TBD' ? String(x.eta).slice(0, 10) : null;
    const due = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
    if (!due || due < today) out.push({ id: x.id, kind: 'job', title: `${x.woNumber ? `${x.woNumber} · ` : ''}${x.title || 'Work order'}`, sub: [x.property, x.assignedTech].filter(Boolean).join(' · ') || null, due, late: !!due, rawStatus: x.rawStatus });
  }
  // Late first (oldest first), then undated.
  return out.sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : 0));
};
const dueLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const INITIAL_DATE = new Date();
export default function CalendarViews({ onChange }: { onChange?: () => void } = {}) {
  const [currentDate, setCurrentDate] = useState(INITIAL_DATE);
  const [view, setView] = useState<'Month' | 'Week' | 'Day' | 'List'>('Month');
  const [scope, setScope] = useState<'me' | 'team'>('me');
  const [activeFilters, setActiveFilters] = useState<Set<CalCategory>>(new Set(['jobs', 'sales', 'todos', 'google']));
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());

  const [events, setEvents] = useState<CalEvent[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const [selectedEvent, setSelectedEvent] = useState<CalEvent | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [editingEvent, setEditingEvent] = useState<CalEvent | null>(null);
  const [inlineEdit, setInlineEdit] = useState(false);
  const [ef, setEf] = useState<{ title: string; date: string; time: string; location: string }>({ title: '', date: '', time: '', location: '' });

  // Which events can be edited/deleted inline. Records (work orders, PM, Google) open in their own screens.
  const EDITABLE_TYPES = new Set(['nexus_event', 'todo', 'tracker_task', 'crm_activity']);
  const isEditable = (e: CalEvent) => !e.id.startsWith('lead-act-') && (!e.type || EDITABLE_TYPES.has(e.type));

  const saveEdit = async (evt: CalEvent, patch: { title: string; start: string; all_day: boolean; location?: string | null }): Promise<boolean> => {
    const t = evt.type ?? 'nexus_event';
    // Due dates are the LOCAL calendar day of the chosen time (not the UTC day).
    const localDay = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    try {
      let ok = false;
      if (t === 'todo') {
        const due = patch.start ? localDay(patch.start) : null;
        ok = (await fetch(`/api/todos/${evt.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: patch.title, due_date: due }) })).ok;
      } else if (t === 'tracker_task') {
        const due = patch.start ? localDay(patch.start) : null;
        ok = (await fetch(`/api/tracker/items/${evt.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: patch.title, due_date: due }) })).ok;
      } else if (t === 'crm_activity') {
        ok = (await fetch(`/api/crm/activities/${evt.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: patch.title, due_at: patch.start }) })).ok;
      } else {
        ok = (await fetch(`/api/calendar/events/${evt.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: patch.title, start: patch.start, all_day: patch.all_day, ...(patch.location !== undefined ? { location: patch.location } : {}) }) })).ok;
      }
      if (!ok) { setEditErr('Couldn’t save that change. Try again.'); return false; }
      setEditErr(null);
      setEvents(prev => prev.map(e => (e.id === evt.id ? { ...e, title: patch.title, start: patch.start, all_day: patch.all_day, ...(patch.location !== undefined ? { location: patch.location } : {}) } : e)));
      return true;
    } catch { setEditErr('Couldn’t save that change. Try again.'); return false; }
  };

  const deleteEvent = async (evt: CalEvent): Promise<boolean> => {
    const t = evt.type ?? 'nexus_event';
    let url: string | null = null;
    if (t === 'todo') url = `/api/todos/${evt.id}`;
    else if (t === 'tracker_task') url = `/api/tracker/items/${evt.id}`;
    else if (t === 'crm_activity') url = `/api/crm/activities/${evt.id}`;
    else if (t === 'nexus_event') url = `/api/calendar/events/${evt.id}`;
    if (!url) return false;
    try {
      const r = await fetch(url, { method: 'DELETE' });
      if (!r.ok) { setNeedsMsg(`Couldn’t delete “${evt.title}”. Try again.`); return false; }
      setEvents(prev => prev.filter(e => e.id !== evt.id));
      return true;
    } catch { setNeedsMsg(`Couldn’t delete “${evt.title}”. Try again.`); return false; }
  };

  // Sync calendar — pull/push Google Calendar via the existing sync endpoint.
  async function handleSyncCalendar() {
    if (syncing) return;
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch('/api/calendar/google/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSyncMsg(data?.error || data?.message || 'Connect Google Calendar first.');
      } else {
        setSyncMsg(data?.message || 'Calendar synced.');
        // Refresh the current month after a successful sync.
        const start = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1).toISOString();
        const end = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0).toISOString();
        setEvents(await loadEvents(start, end, scope));
      }
    } catch {
      setSyncMsg('Could not sync calendar.');
    } finally {
      setSyncing(false);
      setTimeout(() => setSyncMsg(null), 9000);
    }
  }

  // Load events when period/scope changes
  useEffect(() => {
    setIsLoading(true);
    const start = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1).toISOString();
    const end = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0).toISOString();
    loadEvents(start, end, scope).then(data => {
      setEvents(data);
      setIsLoading(false);
    });
  }, [currentDate, scope, view]);
  // Needs a date
  const [needs, setNeeds] = useState<NeedItem[]>([]);
  const [needsTab, setNeedsTab] = useState<'late' | 'none'>('late');
  const [needsOpen, setNeedsOpen] = useState(true);
  const [needsMsg, setNeedsMsg] = useState<string | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  useEffect(() => { loadNeeds(scope).then(setNeeds); }, [scope]);
  const lateNeeds = needs.filter(n => n.late);
  const noDateNeeds = needs.filter(n => !n.late);
  useEffect(() => { if (needsTab === 'late' && lateNeeds.length === 0 && noDateNeeds.length > 0) setNeedsTab('none'); }, [needsTab, lateNeeds.length, noDateNeeds.length]);
  const reschedule = async (item: NeedItem, day: string) => {
    if (!day) return;
    setNeedsMsg(null);
    try {
      const r = item.kind === 'todo'
        ? await fetch(`/api/todos/${item.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_date: day }) })
        // Planning only — no automatic customer/tech texts or emails (the job page has "Send update").
        : await fetch(`/api/maintenance/${item.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scheduled_date: day, send_notifications: false, ...(/^(open|new)$/i.test(item.rawStatus ?? '') ? { status: 'scheduled' } : {}) }) });
      if (!r.ok) { setNeedsMsg(`Couldn’t move “${item.title}”. Try again.`); return; }
      setNeeds(prev => prev.filter(n => !(n.id === item.id && n.kind === item.kind)));
      setNeedsMsg(`Moved “${item.title}” to ${dueLabel(day)}.`);
      setTimeout(() => setNeedsMsg(null), 3500);
      // Show it on the calendar right away.
      const start = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1).toISOString();
      loadEvents(start, start, scope).then(setEvents);
      onChange?.();
    } catch { setNeedsMsg(`Couldn’t move “${item.title}”. Try again.`); }
  };
  const dropOn = (day: Date) => ({
    onDragOver: (e: React.DragEvent) => { if (dragId) { e.preventDefault(); setDropKey(day.toDateString()); } },
    onDragLeave: () => setDropKey(k => (k === day.toDateString() ? null : k)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setDropKey(null); const it = needs.find(n => `${n.kind}:${n.id}` === dragId); setDragId(null); if (it) void reschedule(it, ymdLocal(day)); },
  });
  const renderNeedsPanel = () => {
    if (needs.length === 0 && !needsMsg) return null;
    const list = needsTab === 'late' ? lateNeeds : noDateNeeds;
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
    return (
      <section aria-label="Needs a date" className="mb-3 rounded-2xl border border-black/10 bg-[#FAFAFB]">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
          <button type="button" onClick={() => setNeedsOpen(o => !o)} className="flex items-center gap-2 text-left" aria-expanded={needsOpen}>
            <span className="text-sm font-semibold text-[#1D1D1F]">Needs a date</span>
            {lateNeeds.length > 0 && <span className="rounded-full bg-[#FFECEC] px-2 py-0.5 text-[11px] font-semibold text-[#D70015]">{lateNeeds.length} late</span>}
            {noDateNeeds.length > 0 && <span className="rounded-full bg-[#F0F1F4] px-2 py-0.5 text-[11px] font-semibold text-[#3A3A3C]">{noDateNeeds.length} no date</span>}
            <ChevronDown size={14} className={`text-[#6E6E73] transition-transform ${needsOpen ? 'rotate-180' : ''}`} />
          </button>
          {needsOpen && <div className="flex items-center gap-1 rounded-lg bg-[#E8EBF0] p-0.5 text-xs" role="tablist">
            {([['late', `Late (${lateNeeds.length})`], ['none', `No date (${noDateNeeds.length})`]] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={needsTab === k} onClick={() => setNeedsTab(k)} className={`rounded-md px-2.5 py-1 font-medium ${needsTab === k ? 'bg-white font-semibold text-[#1D1D1F] shadow-sm' : 'text-[#3A3A3C]'}`}>{l}</button>
            ))}
          </div>}
        </div>
        {needsMsg && <div role="status" className={`mx-3.5 mb-2 rounded-lg px-3 py-1.5 text-xs ${/Couldn/.test(needsMsg) ? 'bg-[#FFECEC] text-[#D70015]' : 'bg-[#E8F6EC] text-[#1A7F37]'}`}>{needsMsg}</div>}
        {needsOpen && (
          <div className="max-h-[260px] overflow-y-auto border-t border-black/5 px-2 py-1.5">
            {list.length === 0 ? <div className="px-2 py-4 text-center text-xs text-[#6E6E73]">{needsTab === 'late' ? 'Nothing is late. Nice.' : 'Everything has a date.'}</div> : list.map(n => {
              const key = `${n.kind}:${n.id}`;
              return (
                <div key={key} draggable onDragStart={e => { setDragId(key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key); }} onDragEnd={() => { setDragId(null); setDropKey(null); }}
                  className={`flex flex-wrap items-center gap-2 rounded-xl px-2 py-2 hover:bg-white sm:flex-nowrap ${dragId === key ? 'opacity-50' : ''}`} style={{ cursor: 'grab' }} title="Drag onto a day, or pick a date">
                  <span className="hidden text-[#AEAEB2] sm:inline" aria-hidden>⋮⋮</span>
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: n.kind === 'job' ? CATEGORIES.jobs.color : CATEGORIES.todos.color }} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[#1D1D1F]">{n.title}</div>
                    <div className="truncate text-[11.5px] text-[#6E6E73]">{n.kind === 'job' ? 'Job' : 'Task'}{n.sub ? ` · ${n.sub}` : ''}{n.due ? <span className="text-[#D70015]"> · was due {dueLabel(n.due)}</span> : ''}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" onClick={() => void reschedule(n, ymdLocal(new Date()))} className="rounded-lg border border-black/10 bg-white px-2 py-1 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-[#F0F1F4]">Today</button>
                    <button type="button" onClick={() => void reschedule(n, ymdLocal(tomorrow))} className="rounded-lg border border-black/10 bg-white px-2 py-1 text-[11.5px] font-medium text-[#1D1D1F] hover:bg-[#F0F1F4]">Tomorrow</button>
                    <input type="date" aria-label={`Pick a date for ${n.title}`} min={ymdLocal(new Date())} onChange={e => { if (e.target.value) void reschedule(n, e.target.value); }} className="w-[124px] rounded-lg border border-black/10 bg-white px-1.5 py-[3px] text-[11.5px] text-[#1D1D1F]" />
                  </div>
                </div>
              );
            })}
            {list.length > 0 && <div className="hidden px-2 pb-1 pt-0.5 text-[11px] text-[#8E8E93] sm:block">Tip: drag an item onto a day in the calendar.</div>}
          </div>
        )}
      </section>
    );
  };
  const filteredEvents = useMemo(() => {
    return events.filter(e => activeFilters.has(e.category));
  }, [events, activeFilters]);
  // --- Actions ---
  const handlePrev = () => {
    const newDate = new Date(currentDate);
    if (view === 'Month') newDate.setMonth(newDate.getMonth() - 1);
    if (view === 'Week') newDate.setDate(newDate.getDate() - 7);
    if (view === 'Day' || view === 'List') newDate.setDate(newDate.getDate() - 1);
    setCurrentDate(newDate);
  };
  const handleNext = () => {
    const newDate = new Date(currentDate);
    if (view === 'Month') newDate.setMonth(newDate.getMonth() + 1);
    if (view === 'Week') newDate.setDate(newDate.getDate() + 7);
    if (view === 'Day' || view === 'List') newDate.setDate(newDate.getDate() + 1);
    setCurrentDate(newDate);
  };
  const handleToday = () => setCurrentDate(new Date());
  const toggleFilter = (cat: CalCategory) => {
    const next = new Set(activeFilters);
    if (next.has(cat)) next.delete(cat);
    else next.add(cat);
    setActiveFilters(next);
  };
  // --- Sub-components (Views) ---
  const renderMonthView = () => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const daysInMonth = getDaysInMonth(year, month);
    const firstDay = getFirstDayOfMonth(year, month);
    const cells: (Date | null)[] = [];
    for (let i = 0; i < firstDay; i++) cells.push(null);
    for (let i = 1; i <= daysInMonth; i++) cells.push(new Date(year, month, i));
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-2 grid grid-cols-7 gap-2 rounded-lg border border-black/20 bg-[#F5F5F7] py-2 text-center text-[10px] font-bold uppercase tracking-widest text-[#3A3A3C]">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d}>{d}</div>)}
        </div>
        <div className="grid flex-1 auto-rows-fr grid-cols-7 gap-2">
          {cells.map((date, idx) => {
            if (!date) return <div key={`empty-${idx}`} className="rounded-2xl border border-black/15 bg-[#FAFAFB]" />;
            const isToday = new Date().toDateString() === date.toDateString();
            const isSelected = selectedDate.toDateString() === date.toDateString();
            const dayEvents = filteredEvents.filter(e => new Date(e.start).toDateString() === date.toDateString());
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setSelectedDate(date)}
                {...dropOn(date)}
                className={`relative flex min-h-[84px] flex-col rounded-2xl border p-2 text-left transition-all ${
                  dropKey === date.toDateString()
                    ? 'border-[#0071E3] bg-[#DCE8F8] ring-2 ring-[#0071E3]/40'
                    : isSelected
                    ? 'border-[#0071E3] bg-[#EEF4FF]'
                    : isToday
                    ? 'border-[#0071E3]/50 bg-[#EEF4FF]'
                    : 'border-black/30 bg-white hover:border-[#0071E3]/40 hover:bg-[#F0F1F4]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-bold ${isToday ? 'rounded-md bg-[#0071E3] px-1.5 py-0.5 font-semibold text-white' : 'text-[#1D1D1F]'}`}>{date.getDate()}</span>
                  {isToday && <span className="text-[8px] font-bold uppercase tracking-wider text-[#0071E3]">Today</span>}
                  {!isToday && dayEvents.length > 0 && <span className="h-1.5 w-1.5 rounded-full" style={{ background: '#0071E3', boxShadow: '0 0 6px rgba(0,163,255,0.6)' }} />}
                </div>
                <div className="mt-1 flex flex-col gap-1 overflow-hidden">
                  {dayEvents.slice(0, 2).map(e => {
                    const color = CATEGORIES[e.category].color;
                    return <div key={e.id} className="truncate rounded border px-1.5 py-0.5 text-[9px] font-medium" style={{ background: `${color}1f`, color, borderColor: `${color}4d` }}>{e.title}</div>;
                  })}
                  {dayEvents.length > 2 && <div className="rounded border border-rose-500/30 bg-[#FFECEC] px-1.5 py-0.5 text-center text-[9px] font-bold text-[#D70015]">+{dayEvents.length - 2} more</div>}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderWeekView = () => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const date = currentDate.getDate();
    const dayOfWeek = currentDate.getDay();

    const startOfWeek = new Date(year, month, date - dayOfWeek);
    const weekDays = Array.from({ length: 7 }).map((_, i) => new Date(year, month, startOfWeek.getDate() + i));
    return (
      <div className="flex flex-1 border border-black/10 rounded-2xl overflow-hidden mt-4 bg-white">
        {weekDays.map((day, idx) => {
          const isToday = new Date().toDateString() === day.toDateString();
          const dayEvents = filteredEvents.filter(e => new Date(e.start).toDateString() === day.toDateString());
          return (
            <div key={idx} {...dropOn(day)} className={`flex-1 flex flex-col border-r last:border-r-0 border-black/5 ${dropKey === day.toDateString() ? 'bg-[#DCE8F8]' : ''}`}>
              <div className="p-3 border-b border-black/5 flex flex-col items-center bg-white">
                <span className="text-[10px] uppercase tracking-wider font-semibold mb-1" style={textSecondary}>
                  {day.toLocaleDateString(undefined, { weekday: 'short' })}
                </span>
                <span className={`text-sm w-7 h-7 flex items-center justify-center rounded-full ${isToday ? 'bg-[#0071E3] text-white font-bold' : ''}`} style={!isToday ? textPrimary : {}}>
                  {day.getDate()}
                </span>
              </div>
              <div className="flex-1 p-2 flex flex-col gap-2 overflow-y-auto">
                {dayEvents.map(e => (
                  <button
                    key={e.id}
                    onClick={() => setSelectedEvent(e)}
                    className="text-left p-2 rounded-xl flex flex-col gap-1 transition-colors hover:bg-[#F0F1F4]"
                    style={{ backgroundColor: '#FAFAFB' }}
                  >
                    <div className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full" style={{ backgroundColor: CATEGORIES[e.category].color }} />
                      <span className="text-[10px] font-medium" style={textSecondary}>{formatTime(e.start, e.all_day)}</span>
                    </div>
                    <span className="text-xs font-medium leading-tight" style={textPrimary}>{e.title}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    );
  };
  const renderDayView = () => {
    const dayEvents = filteredEvents
      .filter(e => new Date(e.start).toDateString() === currentDate.toDateString())
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    return (
      <div className="flex-1 flex flex-col mt-4 max-w-2xl">
        <h2 className="text-xl font-medium mb-6" style={textPrimary}>
          {currentDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
        </h2>
        {dayEvents.length === 0 ? (
          <div className="p-8 text-center" style={textSecondary}>No events today.</div>
        ) : (
          <div className="flex flex-col gap-3">
            {dayEvents.map(e => (
              <button
                key={e.id}
                onClick={() => setSelectedEvent(e)}
                className="w-full text-left p-4 rounded-2xl flex items-center gap-4 transition-colors hover:bg-[#F7F8FA]"
                style={glassBg}
              >
                <div className="w-24 text-sm font-medium flex-shrink-0" style={textSecondary}>
                  {formatTime(e.start, e.all_day)}
                </div>
                <div className="w-1 h-8 rounded-full" style={{ backgroundColor: CATEGORIES[e.category].color }} />
                <div className="flex-1">
                  <div className="text-base font-medium" style={textPrimary}>{e.title}</div>
                  {e.location && (
                    <div className="text-xs mt-1 flex items-center gap-1" style={textSecondary}>
                      <MapPin size={12} /> {e.location}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };
  const renderListView = () => {
    const sorted = [...filteredEvents].sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    const grouped = sorted.reduce((acc, e) => {
      const d = new Date(e.start).toDateString();
      if (!acc[d]) acc[d] = [];
      acc[d].push(e);
      return acc;
    }, {} as Record<string, CalEvent[]>);
    return (
      <div className="flex-1 overflow-y-auto mt-4 max-w-2xl pr-4">
        {Object.entries(grouped).map(([dateStr, evts]) => {
          const d = new Date(dateStr);
          const isToday = new Date().toDateString() === d.toDateString();
          return (
            <div key={dateStr} className="mb-8">
              <div className="text-sm font-semibold mb-3 flex items-center gap-2" style={textPrimary}>
                {isToday && <span className="px-2 py-0.5 rounded text-[10px] uppercase bg-[#0071E3] text-white">Today</span>}
                {d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
              </div>
              <div className="flex flex-col gap-2">
                {evts.map(e => (
                  <button
                    key={e.id}
                    onClick={() => setSelectedEvent(e)}
                    className="w-full text-left p-3 rounded-2xl flex items-center gap-4 transition-colors hover:bg-[#F7F8FA]"
                    style={{ backgroundColor: '#FAFAFB', border: '1px solid rgba(0,0,0,0.08)' }}
                  >
                    <div className="w-16 text-xs font-medium text-right flex-shrink-0" style={textSecondary}>
                      {formatTime(e.start, e.all_day)}
                    </div>
                    <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: CATEGORIES[e.category].color }} />
                    <div className="flex-1 text-sm font-medium truncate" style={textPrimary}>{e.title}</div>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {sorted.length === 0 && <div className="text-sm p-4" style={textSecondary}>No upcoming events found.</div>}
      </div>
    );
  };
  // --- Render Modals ---
  const renderEventPopover = () => {
    if (!selectedEvent) return null;
    const cat = CATEGORIES[selectedEvent.category];
    const editable = isEditable(selectedEvent);
    const inp = { color: 'rgba(234,241,248,0.92)', background: '#0f1a26', border: '1px solid rgba(150,180,210,0.28)' } as React.CSSProperties;
    const startEdit = () => {
      const d = new Date(selectedEvent.start); const pad = (n: number) => String(n).padStart(2, '0');
      setEf({ title: selectedEvent.title, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: selectedEvent.all_day ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`, location: selectedEvent.location ?? '' });
      setInlineEdit(true);
    };
    const saveInline = async () => {
      const startIso = ef.date ? new Date(`${ef.date}T${ef.time || '09:00'}:00`).toISOString() : selectedEvent.start;
      const ok = await saveEdit(selectedEvent, { title: ef.title.trim() || selectedEvent.title, start: startIso, all_day: !ef.time, ...((selectedEvent.type ?? 'nexus_event') === 'nexus_event' ? { location: ef.location || null } : {}) });
      if (ok) {
        setSelectedEvent(prev => (prev ? { ...prev, title: ef.title.trim() || prev.title, start: startIso, all_day: !ef.time, location: ef.location || null } : prev));
        setInlineEdit(false);
        onChange?.();
      }
    };
    const close = () => { setSelectedEvent(null); setInlineEdit(false); setEditErr(null); };
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[rgba(15,23,42,0.42)] backdrop-blur-sm" onClick={close}>
        <div onClick={e => e.stopPropagation()} className="w-full max-w-sm rounded-3xl overflow-hidden flex flex-col relative max-h-[85dvh]" style={{ backgroundColor: '#FFFFFF', border: '1px solid rgba(0,0,0,0.12)' }}>
          <div className="p-5 flex flex-col gap-4 min-h-0 flex-1 overflow-y-auto" style={{ overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }}>
            <div className="flex justify-between items-start">
              <div className="px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider" style={{ backgroundColor: `${cat.color}20`, color: cat.color }}>{cat.label}</div>
              <div className="flex items-center gap-1">
                {editable && !inlineEdit && (<button onClick={startEdit} className="rounded-full p-1.5 hover:bg-[#F0F1F4]" style={textSecondary} aria-label="Edit event"><Pencil size={16} /></button>)}
                {editable && (<button onClick={async () => { const ev = selectedEvent; close(); await deleteEvent(ev); onChange?.(); }} className="rounded-full p-1.5 hover:bg-[#F0F1F4]" style={textSecondary} aria-label="Delete event"><Trash2 size={16} /></button>)}
                <button onClick={close} className="rounded-full p-1.5 hover:bg-[#F0F1F4]" style={textSecondary} aria-label="Close"><X size={18} /></button>
              </div>
            </div>

            {inlineEdit ? (
              <div className="flex flex-col gap-3">
                {editErr && <div role="alert" className="rounded-lg px-3 py-1.5 text-xs bg-[#FFECEC] text-[#D70015]">{editErr}</div>}
                <input value={ef.title} onChange={e => setEf(f => ({ ...f, title: e.target.value }))} placeholder="Event title" className="w-full bg-transparent border-b border-black/10 outline-none px-1 py-1.5 text-xl font-semibold placeholder:text-[#8E8E93]" style={textPrimary} />
                <div className="grid grid-cols-2 gap-3">
                  <input type="date" value={ef.date} onChange={e => setEf(f => ({ ...f, date: e.target.value }))} className="w-full rounded-xl px-3 py-2.5 text-sm outline-none" style={inp} />
                  <input type="time" value={ef.time} onChange={e => setEf(f => ({ ...f, time: e.target.value }))} className="w-full rounded-xl px-3 py-2.5 text-sm outline-none" style={inp} />
                </div>
                <input value={ef.location} onChange={e => setEf(f => ({ ...f, location: e.target.value }))} placeholder="Add location" className="w-full rounded-xl px-3 py-2.5 text-sm outline-none" style={inp} />
                <div className="flex justify-end gap-2 pt-1">
                  <button onClick={() => setInlineEdit(false)} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-[#F7F8FA]" style={textSecondary}>Cancel</button>
                  <button onClick={saveInline} className="px-5 py-2 rounded-xl text-sm font-semibold" style={{ background: '#3f7fb8', color: '#1D1D1F' }}>Save</button>
                </div>
              </div>
            ) : (
              <>
                <h3 className="text-xl font-semibold leading-tight" style={textPrimary}>{selectedEvent.title}</h3>
                <div className="flex flex-col gap-2.5 text-sm" style={textSecondary}>
                  <div className="flex items-center gap-2">
                    <Clock size={16} />
                    <span>
                      {new Date(selectedEvent.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                      {' • '}
                      {formatTime(selectedEvent.start, selectedEvent.all_day)}
                      {selectedEvent.end && ` - ${formatTime(selectedEvent.end)}`}
                    </span>
                  </div>
                  {selectedEvent.location && (<div className="flex items-center gap-2"><MapPin size={16} /><span>{selectedEvent.location}</span></div>)}
                </div>
              </>
            )}
          </div>

          {!inlineEdit && selectedEvent.href && (
            <div className="p-4 border-t flex gap-3" style={{ borderColor: 'rgba(0,0,0,0.08)', backgroundColor: '#FFFFFF' }}>
              <a href={selectedEvent.href} className="flex-1 py-2.5 rounded-xl text-sm font-medium text-center transition-colors hover:opacity-90" style={{ backgroundColor: '#0071E3', color: '#FFFFFF' }}>Open</a>
            </div>
          )}
        </div>
      </div>
    );
  };
  const renderAddModal = () => {
    if (!isAddModalOpen) return null;
    const handleSave = async (e: React.FormEvent) => {
      e.preventDefault();
      const form = e.target as HTMLFormElement;
      const dateVal = (form.elements.namedItem('dateStr') as HTMLInputElement)?.value;
      const timeVal = (form.elements.namedItem('timeStr') as HTMLInputElement)?.value;
      const startIso = dateVal ? new Date(`${dateVal}T${timeVal || '09:00'}:00`).toISOString() : new Date().toISOString();
      const titleVal = (form.elements.namedItem('titleStr') as HTMLInputElement).value;
      if (editingEvent) {
        await saveEdit(editingEvent, { title: titleVal, start: startIso, all_day: !timeVal });
        setEditingEvent(null);
        setIsAddModalOpen(false);
        return;
      }
      const newEvt = await createEvent({
        title: titleVal,
        start: startIso,
        all_day: !timeVal,
        category: (form.elements.namedItem('category') as HTMLInputElement)?.value as CalCategory,
        scope: scope,
      });
      setEvents([...events, newEvt]);
      setIsAddModalOpen(false);
      onChange?.();
    };
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[rgba(15,23,42,0.42)] backdrop-blur-sm">
        <div className="w-full max-w-md rounded-3xl flex flex-col relative max-h-[85dvh] overflow-hidden" style={{ backgroundColor: '#FFFFFF', border: '1px solid rgba(0,0,0,0.12)' }}>
          <div className="p-5 border-b flex justify-between items-center" style={{ borderColor: 'rgba(0,0,0,0.08)' }}>
            <h3 className="text-lg font-medium" style={textPrimary}>{editingEvent ? 'Edit Event' : 'Add Event'}</h3>
            <button onClick={() => { setIsAddModalOpen(false); setEditingEvent(null); }} className="p-1 rounded-full hover:bg-[#F0F1F4]" style={textSecondary}><X size={18} /></button>
          </div>

          <form onSubmit={handleSave} className="p-5 flex flex-col gap-4 overflow-y-auto" style={{ overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }}>
            <div>
              <input name="titleStr" type="text" placeholder="Event title" defaultValue={editingEvent?.title ?? ''} required className="w-full bg-transparent border-b border-black/10 outline-none px-2 py-2 text-lg placeholder:text-[#8E8E93]" style={textPrimary} />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <input name="dateStr" type="date" defaultValue={editingEvent ? String(editingEvent.start).split('T')[0] : ''} required className="w-full bg-[#F5F5F7] border outline-none px-3 py-2.5 rounded-xl text-sm" style={{ ...textPrimary, borderColor: 'rgba(0,0,0,0.12)' }} />
              <input name="timeStr" type="time" defaultValue={editingEvent && !editingEvent.all_day ? (String(editingEvent.start).split('T')[1]?.slice(0,5) ?? '') : ''} className="w-full bg-[#F5F5F7] border outline-none px-3 py-2.5 rounded-xl text-sm" style={{ ...textPrimary, borderColor: 'rgba(0,0,0,0.12)' }} />
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(CATEGORIES) as CalCategory[]).map(cat => (
                <label key={cat} className="flex items-center gap-2 text-sm p-2 rounded-xl cursor-pointer hover:bg-[#F7F8FA] border border-transparent has-[:checked]:border-black/10">
                  <input type="radio" name="category" value={cat} defaultChecked={cat === (editingEvent?.category ?? 'jobs')} className="hidden" />
                  <div className="w-3 h-3 rounded-full" style={{ backgroundColor: CATEGORIES[cat].color }} />
                  <span style={textPrimary}>{CATEGORIES[cat].label}</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-3 mt-4">
              <button type="button" onClick={() => { setIsAddModalOpen(false); setEditingEvent(null); }} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-[#F7F8FA]" style={textSecondary}>Cancel</button>
              <button type="submit" className="px-5 py-2 rounded-xl text-sm font-medium transition-colors hover:opacity-90" style={{ backgroundColor: '#0071E3', color: '#FFFFFF' }}>{editingEvent ? 'Save changes' : 'Save Event'}</button>
            </div>
          </form>
        </div>
      </div>
    );
  };
  const renderDayInspector = () => {
    const dayEvents = filteredEvents
      .filter(e => new Date(e.start).toDateString() === selectedDate.toDateString())
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    const dLabel = selectedDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    return (
      <div className="hidden w-80 shrink-0 flex-col rounded-2xl border border-black/10 p-4 lg:flex" style={{ background: '#F5F5F7' }}>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-widest text-[#0071E3]">Day Inspector</span>
          <span className="rounded-full border border-black/5 bg-[#F5F5F7] px-2 py-0.5 text-[10px] font-semibold text-[#3A3A3C]">{dayEvents.length} items</span>
        </div>
        <h3 className="mb-3 text-lg font-semibold text-[#1D1D1F]">{dLabel}</h3>
        <hr className="mb-3 border-black/10" />
        <div className="flex max-h-[440px] min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          {dayEvents.length === 0 ? (
            <div className="rounded-2xl border border-black/5 bg-white py-14 text-center text-xs text-[#3A3A3C]">No events scheduled for this day.</div>
          ) : dayEvents.map(e => {
            const color = CATEGORIES[e.category].color;
            return (
              <button key={e.id} onClick={() => setSelectedEvent(e)} className="rounded-2xl border bg-white p-3.5 text-left transition-all hover:scale-[1.02]" style={{ borderColor: `${color}55` }}>
                <span className="text-[10px] font-bold uppercase tracking-wide text-[#1D1D1F]">{formatTime(e.start, e.all_day)}{e.end ? ` - ${formatTime(e.end)}` : ''}</span>
                <h4 className="mt-0.5 text-sm font-bold text-[#1D1D1F]">{e.title}</h4>
                <div className="mt-2 flex items-center gap-2">
                  <span className="rounded-full border px-2 py-0.5 text-[9px] font-bold" style={{ background: `${color}1a`, color, borderColor: `${color}4d` }}>{CATEGORIES[e.category].label}</span>
                  {e.location && <span className="truncate text-[10px] text-[#1D1D1F]">{e.location}</span>}
                </div>
              </button>
            );
          })}
        </div>
        <button onClick={() => setIsAddModalOpen(true)} className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[#0071E3]/40 bg-[#EEF4FF] py-2.5 text-xs font-bold text-[#0071E3] shadow-[0_0_15px_rgba(0,163,255,0.2)] transition-all hover:bg-[#DCE8F8]">
          <Plus size={14} /> Add to {selectedDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </button>
      </div>
    );
  };

  const monthLabel = currentDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <div className="relative flex w-full flex-1 flex-col rounded-[14px] p-1 font-sans" style={{ background: '#FFFFFF', boxShadow: '0 1px 2px rgba(10,20,40,0.06), 0 8px 24px rgba(10,20,40,0.08)', color: '#1D1D1F' }}>
      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.5rem] p-4" style={{ background: 'transparent' }}>

      <div className="relative z-10 mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-black/10 bg-white p-1 text-xs font-medium text-[#1D1D1F]">
          {(['Month', 'Week', 'Day', 'List'] as const).map(mode => (
            <button key={mode} onClick={() => setView(mode)} className={`rounded-lg px-3 py-1 transition-all ${view === mode ? 'border border-[#0071E3]/40 bg-[#EEF4FF] font-bold text-[#0071E3]' : 'hover:text-[#1D1D1F]'}`}>{mode}</button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-black/10 bg-white px-1 py-1 text-[#3A3A3C]">
            <button onClick={handlePrev} className="rounded-lg p-1.5 hover:bg-[#F0F1F4]"><ChevronLeft size={16} /></button>
            <button onClick={() => { const t = new Date(); setCurrentDate(t); setSelectedDate(t); }} className="rounded-lg px-2.5 py-1 text-xs font-semibold hover:bg-[#F0F1F4]">Today</button>
            <button onClick={handleNext} className="rounded-lg p-1.5 hover:bg-[#F0F1F4]"><ChevronRight size={16} /></button>
          </div>
          <span className="min-w-[128px] text-center text-lg font-bold text-[#1D1D1F]">{monthLabel}</span>
          <button onClick={() => setIsAddModalOpen(true)} className="flex items-center gap-1.5 rounded-xl border border-[#0071E3]/40 bg-[#EEF4FF] px-3.5 py-1.5 text-xs font-bold text-[#0071E3] shadow-[0_0_15px_rgba(0,163,255,0.25)] transition-all hover:bg-[#DCE8F8]"><Plus size={14} /> Add Event</button>
        </div>
      </div>

      <div className="relative z-10 mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {(Object.keys(CATEGORIES) as CalCategory[]).map(cat => {
            const isActive = activeFilters.has(cat); const color = CATEGORIES[cat].color;
            return (
              <button key={cat} onClick={() => toggleFilter(cat)} className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-all ${isActive ? 'bg-[#F5F5F7] text-[#1D1D1F]' : 'border-black/5 bg-white text-[#1D1D1F] hover:border-black/10'}`} style={isActive ? { borderColor: `${color}66` } : undefined}>
                <span className="h-2 w-2 rounded-full" style={{ background: color }} />
                {CATEGORIES[cat].label}
              </button>
            );
          })}
          {isLoading && <span className="ml-1 animate-pulse text-[10px] text-[#3A3A3C]">Updating...</span>}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative flex items-center gap-1.5 rounded-full border border-black/5 bg-white px-2.5 py-1 text-xs text-[#1D1D1F]">
            <Calendar size={12} />
            <select value={scope} onChange={e => setScope(e.target.value as 'me' | 'team')} className="cursor-pointer appearance-none bg-transparent pr-4 outline-none">
              <option value="me" className="bg-neutral-900">My Calendar</option>
              <option value="team" className="bg-neutral-900">My Team</option>
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-2" />
          </div>
          <button onClick={handleSyncCalendar} disabled={syncing} className="rounded-full border border-black/5 bg-white px-3 py-1 text-xs font-medium text-[#1D1D1F] transition-colors hover:border-black/10 disabled:opacity-50">{syncing ? 'Syncing...' : 'Sync'}</button>
        </div>
      </div>

      {syncMsg && (<div className="relative z-10 mb-3 rounded-lg px-3 py-2 text-xs" style={{ background: '#EEF4FF', border: '1px solid rgba(0,163,255,0.28)', color: '#0071E3' }}>{syncMsg}</div>)}

      <div className="relative z-10 flex min-h-0 flex-1 gap-4">
        <div className="flex min-w-0 flex-1 flex-col">
          {renderNeedsPanel()}
          {view === 'Month' && renderMonthView()}
          {view === 'Week' && renderWeekView()}
          {view === 'Day' && renderDayView()}
          {view === 'List' && renderListView()}
        </div>
        {renderDayInspector()}
      </div>
      </div>

      {renderEventPopover()}
      {renderAddModal()}
    </div>
  );
}
