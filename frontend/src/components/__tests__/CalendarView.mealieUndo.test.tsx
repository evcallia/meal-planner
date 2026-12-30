import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { CalendarView, resetCalendarSessionLoaded } from '../CalendarView';
import { UndoProvider } from '../../contexts/UndoContext';
import { linkHtml } from '../../utils/mealieLink';
import { installFakeSelection } from '../../test/fakeSelection';

vi.mock('../../api/client', () => ({
  getDays: vi.fn(),
  getEvents: vi.fn(() => Promise.resolve({})),
  updateNotes: vi.fn(),
  toggleItemized: vi.fn(() => Promise.resolve({})),
  hideCalendarEvent: vi.fn(),
  unhideCalendarEvent: vi.fn(),
  getHiddenCalendarEvents: vi.fn(() => Promise.resolve([])),
}));

vi.mock('../../db', () => ({
  saveLocalNote: vi.fn(),
  queueChange: vi.fn(),
  getLocalNotesForRange: vi.fn(() => Promise.resolve([])),
  saveLocalCalendarEvents: vi.fn(),
  getLocalCalendarEventsForRange: vi.fn(() => Promise.resolve({})),
  getLocalHiddenEvents: vi.fn(() => Promise.resolve([])),
  saveLocalHiddenEvent: vi.fn(),
  deleteLocalHiddenEvent: vi.fn(),
  generateTempId: vi.fn(() => 'temp-hidden'),
}));

vi.mock('../../hooks/useOnlineStatus', () => ({
  useOnlineStatus: vi.fn(() => true),
}));

import { getDays, updateNotes } from '../../api/client';

const caret = installFakeSelection();

const recipes = [
  { id: 'a1', slug: 'chicken-tikka-masala', name: 'Chicken Tikka Masala' },
  { id: 'd4', slug: 'tacos', name: 'Tacos' },
];
const URL = 'https://mealie.example';

const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

function serveNotes(notes: string) {
  vi.mocked(getDays).mockResolvedValue([
    { date: today, meal_note: { id: 'n1', date: today, notes, items: [], updated_at: '2026-01-01T00:00:00Z' }, events: [] },
  ]);
  vi.mocked(updateNotes).mockImplementation(async (date: string, n: string) => (
    { id: 'n1', date, notes: n, items: [], updated_at: '2026-01-01T00:00:00Z' }
  ));
}

function renderCalendar(suggest: boolean) {
  render(
    <UndoProvider id={`mealie-undo-${Math.random()}`}>
      <CalendarView onTodayRefReady={vi.fn()} mealie={{ suggest, recipes, publicUrl: URL }} />
    </UndoProvider>
  );
}

const card = () => document.querySelector(`[data-day-date="${today}"]`) as HTMLElement;
const findCard = () => waitFor(() => { expect(card()).not.toBeNull(); return card(); });
const undoKey = () => fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
const redoKey = () => fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
const lastSaved = () => vi.mocked(updateNotes).mock.calls.at(-1)?.[1];

describe('CalendarView undo of Mealie links', () => {
  beforeEach(() => {
    resetCalendarSessionLoaded();
    vi.clearAllMocks();
  });

  it('undo of Unlink restores the link; redo unlinks again', async () => {
    const linked = `Pizza<div>${linkHtml(recipes[1], URL)} night</div>`;
    serveNotes(linked);
    renderCalendar(false);
    const menuButton = await within(await findCard()).findByRole('button', { name: 'Recipe link' });

    fireEvent.click(menuButton);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Unlink / }));
    await waitFor(() => expect(lastSaved()).toBe('Pizza<div>Tacos night</div>'));
    expect(within(card()).queryByRole('button', { name: 'Recipe link' })).toBeNull();

    undoKey();
    await waitFor(() => expect(lastSaved()).toBe(linked));
    expect(await within(card()).findByRole('button', { name: 'Recipe link' })).toBeInTheDocument();

    redoKey();
    await waitFor(() => expect(lastSaved()).toBe('Pizza<div>Tacos night</div>'));
    await waitFor(() => expect(within(card()).queryByRole('button', { name: 'Recipe link' })).toBeNull());
  });

  it('undo of unlinking one of two recipes restores both; redo unlinks only that one', async () => {
    const linked = `${linkHtml(recipes[0], URL)} + ${linkHtml(recipes[1], URL)}`;
    const unlinked = `${linkHtml(recipes[0], URL)} + Tacos`;
    serveNotes(linked);
    renderCalendar(false);
    fireEvent.click(await within(await findCard()).findByRole('button', { name: 'Recipe links' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unlink Tacos' }));
    await waitFor(() => expect(lastSaved()).toBe(unlinked));
    expect(await within(card()).findByRole('button', { name: 'Recipe link' })).toBeInTheDocument();

    undoKey();
    await waitFor(() => expect(lastSaved()).toBe(linked));
    expect(await within(card()).findByRole('button', { name: 'Recipe links' })).toBeInTheDocument();

    redoKey();
    await waitFor(() => expect(lastSaved()).toBe(unlinked));
    expect(await within(card()).findByRole('button', { name: 'Recipe link' })).toBeInTheDocument();
  });

  it('undo of linking a second recipe on a line keeps the first link', async () => {
    const first = `${linkHtml(recipes[0], URL)} + t`;
    serveNotes(first);
    renderCalendar(true);
    fireEvent.click(await within(await findCard()).findByText('Chicken Tikka Masala'));
    const editor = card().querySelector('[contenteditable]') as HTMLElement;
    const node = editor.lastChild as Text;
    node.data = ' + tac';
    caret.caretAt(node, node.data.length);
    fireEvent.input(editor);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Tacos' }));
    fireEvent.blur(editor);
    const both = `${linkHtml(recipes[0], URL)} + ${linkHtml(recipes[1], URL)}`;
    await waitFor(() => expect(lastSaved()).toBe(both));

    undoKey();
    await waitFor(() => expect(lastSaved()).toBe(first));
    expect(await within(card()).findByRole('button', { name: 'Recipe link' })).toBeInTheDocument();

    redoKey();
    await waitFor(() => expect(lastSaved()).toBe(both));
    expect(await within(card()).findByRole('button', { name: 'Recipe links' })).toBeInTheDocument();
  });

  it('undo of a picked suggestion restores the typed text; redo links again', async () => {
    serveNotes('Pizza');
    renderCalendar(true);
    fireEvent.click(await within(await findCard()).findByText('Pizza'));
    const editor = card().querySelector('[contenteditable]') as HTMLElement;
    const node = editor.firstChild as Text;
    node.data = 'chick';
    caret.caretAt(node, 5);
    fireEvent.input(editor);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Chicken Tikka Masala' }));
    fireEvent.blur(editor);
    await waitFor(() => expect(lastSaved()).toBe(linkHtml(recipes[0], URL)));

    undoKey();
    await waitFor(() => expect(lastSaved()).toBe('Pizza'));
    await waitFor(() => expect(within(card()).queryByRole('button', { name: 'Recipe link' })).toBeNull());

    redoKey();
    await waitFor(() => expect(lastSaved()).toBe(linkHtml(recipes[0], URL)));
    expect(await within(card()).findByRole('button', { name: 'Recipe link' })).toBeInTheDocument();
  });
});
