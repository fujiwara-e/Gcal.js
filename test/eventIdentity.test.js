import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from 'sqlite3';
import { promisify } from 'node:util';
import {
  applyEventSync,
  fetchEventsFromDatabase,
  insertCalendarListToDatabase,
  insertEventsToDatabase,
} from '../src/services/databaseService.js';

const originalDirectory = process.cwd();
let directory;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gcal-event-identity-'));
  await mkdir(join(directory, 'db'));
  process.chdir(directory);
});
afterEach(async () => {
  process.chdir(originalDirectory);
  await rm(directory, { recursive: true, force: true });
});

async function query(sql) {
  const db = new sqlite3.Database('./db/Gcal.db');
  try {
    return await promisify(db.all).call(db, sql);
  } finally {
    await promisify(db.close).call(db);
  }
}

const event = {
  id: 'same',
  start: new Date('2026-12-01T09:00:00Z'),
  end: new Date('2026-12-01T10:00:00Z'),
  calendarId: 'work',
  summary: 'Meeting',
};

test('event updates are scoped to one calendar even with matching IDs', async () => {
  await insertEventsToDatabase([event, { ...event, calendarId: 'home' }]);
  await insertEventsToDatabase([{ ...event, summary: 'Rescheduled' }]);
  const events = await fetchEventsFromDatabase([{ id: 'home' }, { id: 'work' }]);
  assert.equal(events.length, 2);
  assert.equal(events.find(e => e.calendarId === 'home').summary, 'Meeting');
  assert.equal(events.find(e => e.calendarId === 'work').summary, 'Rescheduled');
});

test('a cancellation preserves the matching ID in another calendar', async () => {
  const calendar = { id: 'work', summary: 'Work', syncToken: 'before' };
  await insertCalendarListToDatabase([calendar]);
  await insertEventsToDatabase([event, { ...event, calendarId: 'home' }]);
  await applyEventSync([{
    calendar,
    previousToken: 'before',
    nextToken: 'after',
    events: [],
    deletedIds: ['same'],
  }]);
  assert.deepEqual(await query('SELECT calendarId FROM Events'), [{ calendarId: 'home' }]);
});

test('a legacy cache migrates once, retaining old rows and filling missing columns', async () => {
  await query('CREATE TABLE Events (id TEXT PRIMARY KEY, calendarId TEXT, summary TEXT)');
  await query("INSERT INTO Events VALUES ('same', 'home', 'Original')");
  await insertEventsToDatabase([event]);
  await insertEventsToDatabase([]);
  const rows = await query('SELECT calendarId, summary, itemType, allDay FROM Events ORDER BY calendarId');
  assert.deepEqual(rows, [
    { calendarId: 'home', summary: 'Original', itemType: 'event', allDay: null },
    { calendarId: 'work', summary: 'Meeting', itemType: 'event', allDay: null },
  ]);
});

test('failed migration preserves every legacy row', async () => {
  await query('CREATE TABLE Events (id TEXT, calendarId TEXT, summary TEXT)');
  await query("INSERT INTO Events VALUES ('same', 'work', 'One'), ('same', 'work', 'Two')");
  await assert.rejects(insertEventsToDatabase([]), /UNIQUE constraint failed/);
  assert.deepEqual(await query('SELECT summary FROM Events ORDER BY summary'), [
    { summary: 'One' }, { summary: 'Two' },
  ]);
});
