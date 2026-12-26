import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { syncEvents } from '../src/services/calendarService.js';
import {
  fetchCalendarsFromDatabase,
  fetchEventsFromDatabase,
  insertCalendarListToDatabase,
} from '../src/services/databaseService.js';

const cwd = process.cwd();
let directory;
let calendar;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gcal-sync-'));
  await fs.mkdir(path.join(directory, 'db'));
  process.chdir(directory);
  calendar = { id: 'one', summary: 'One', syncToken: null };
  await insertCalendarListToDatabase([calendar]);
});
afterEach(async () => {
  process.chdir(cwd);
  await fs.rm(directory, { recursive: true, force: true });
});

function event(id, summary = id) {
  return { id, summary, status: 'confirmed', start: { date: '2026-01-01' }, end: { date: '2026-01-02' } };
}

function api(respond) {
  return { async request({ params }) { return { data: respond(params) }; } };
}

async function seed() {
  await syncEvents(api(() => ({
    items: [event('old'), event('keep')], nextSyncToken: 'original',
  })), [calendar]);
}

async function summaries(cal = calendar) {
  return (await fetchEventsFromDatabase([cal])).map(e => e.summary).sort();
}

function expired() {
  throw Object.assign(new Error('expired'), { code: 410 });
}

test('initial and incremental sync follow empty pages and apply cancellations without dates', async () => {
  for (const token of [null, 'first']) {
    const calls = [];
    await syncEvents(api(({ syncToken, pageToken }) => {
      assert.equal(syncToken ?? null, token);
      calls.push(pageToken);
      if (!pageToken) return {
        items: token ? [{ id: 'old', status: 'cancelled' }] : [event('old')],
        nextPageToken: 'middle',
      };
      if (pageToken === 'middle') return { nextPageToken: 'last' };
      return { items: [event('keep', token ? 'changed' : 'keep')], nextSyncToken: token ? 'second' : 'first' };
    }), [calendar]);
    assert.deepEqual(calls, [undefined, 'middle', 'last']);
    assert.deepEqual(await summaries(), token ? ['changed'] : ['keep', 'old']);
  }
  assert.equal(calendar.syncToken, 'second');
  assert.equal((await fetchCalendarsFromDatabase())[0].syncToken, 'second');
});

for (const full of [false, true]) {
  const mode = full ? '410 recovery' : 'incremental sync';
  test(mode + ' preserves cache on a later page failure', async () => {
    await seed();
    await assert.rejects(syncEvents(api(({ syncToken, pageToken }) => {
      if (full && syncToken) expired();
      if (pageToken) throw new Error('offline');
      return { items: [event('new')], nextPageToken: 'more' };
    }), [calendar]), /offline/);
    assert.deepEqual(await summaries(), ['keep', 'old']);
    assert.equal(calendar.syncToken, 'original');
    assert.equal((await fetchCalendarsFromDatabase())[0].syncToken, 'original');
  });

  test(mode + ' rolls back deletions, updates and token on write failure, then retries after restart', async () => {
    await seed();
    const db = new sqlite3.Database('./db/Gcal.db');
    await new Promise((resolve, reject) => {
      db.run(`CREATE TRIGGER reject_bad BEFORE INSERT ON Events WHEN NEW.id = 'bad'
        BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`, err => err ? reject(err) : resolve());
    });
    await new Promise(resolve => db.close(resolve));
    const auth = fail => api(({ syncToken, pageToken }) => {
      if (full && syncToken) expired();
      assert.equal(syncToken, full ? undefined : 'original');
      if (!pageToken) return {
        items: [event('keep', 'updated'), ...(full ? [] : [{ id: 'old', status: 'cancelled' }])],
        nextPageToken: 'more',
      };
      return { items: [event(fail ? 'bad' : 'new')], nextSyncToken: 'fresh' };
    });
    await assert.rejects(syncEvents(auth(true), [calendar]), /simulated failure/);
    assert.deepEqual(await summaries(), ['keep', 'old']);
    assert.equal(calendar.syncToken, 'original');
    const restarted = await fetchCalendarsFromDatabase();
    assert.equal(restarted[0].syncToken, 'original');
    await syncEvents(auth(false), restarted);
    assert.deepEqual(await summaries(), ['new', 'updated']);
    assert.equal(restarted[0].syncToken, 'fresh');
  });
}

test('410 on a later page discards partial changes and replaces only the expired calendar', async () => {
  await seed();
  const other = { id: 'two', summary: 'Two', syncToken: null };
  await insertCalendarListToDatabase([other]);
  await syncEvents(api(() => ({ items: [event('keep')], nextSyncToken: 'other' })), [other]);
  await syncEvents(api(({ syncToken, pageToken }) => {
    if (pageToken) expired();
    if (syncToken) return { items: [event('partial')], nextPageToken: 'more' };
    return { items: [], nextSyncToken: 'fresh' };
  }), [calendar]);
  assert.deepEqual(await summaries(), []);
  assert.deepEqual(await summaries(other), ['keep']);
  assert.equal(calendar.syncToken, 'fresh');
});

test('410 recovery keeps tentative events and refuses to replace the cache without a final token', async () => {
  await seed();
  const recover = nextSyncToken => api(({ syncToken }) => {
    if (syncToken) expired();
    return { items: [{ ...event('tentative'), status: 'tentative' }], nextSyncToken };
  });
  await assert.rejects(syncEvents(recover(), [calendar]), /Missing sync token/);
  assert.deepEqual(await summaries(), ['keep', 'old']);
  assert.equal(calendar.syncToken, 'original');
  await syncEvents(recover('fresh'), [calendar]);
  assert.deepEqual(await summaries(), ['tentative']);
});

test('a stale sync cannot overwrite a newer committed result', async () => {
  await seed();
  const stale = { ...calendar };
  await syncEvents(api(() => ({ items: [event('keep', 'latest')], nextSyncToken: 'new' })), [calendar]);
  await assert.rejects(syncEvents(api(() => ({
    items: [event('keep', 'stale')], nextSyncToken: 'late',
  })), [stale]), /Calendar changed/);
  assert.deepEqual(await summaries(), ['latest', 'old']);
  assert.equal((await fetchCalendarsFromDatabase())[0].syncToken, 'new');
});
