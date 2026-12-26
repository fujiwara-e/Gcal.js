import Event from '../models/event.js';
import fs2 from 'fs';
import { createCalendarClient } from './googleApi.js';
import {
  insertCalendarListToDatabase,
  fetchCalendarsFromDatabase,
  hasCalendarListCache,
  applyEventSync,
  insertEventsToDatabase,
  fetchEventsFromDatabase,
} from './databaseService.js';
import { convertToDateTime } from '../utils/dateUtils.js';

/**
 * Fetch all calendar which the user can access to.
 *
 * @param {google.auth.OAuth2} auth An authorized OAuth2 client.
 */
export async function fetchCalendars(auth) {
  const calendar = createCalendarClient({ version: 'v3', auth });
  const [res, colorRes] = await Promise.all([calendar.calendarList.list(), calendar.colors.get()]);
  const items = [...(res.data.items || [])];
  let pageToken = res.data.nextPageToken;
  while (pageToken) {
    const page = await calendar.calendarList.list({ pageToken });
    items.push(...(page.data.items || []));
    pageToken = page.data.nextPageToken;
  }
  const colorPalette = colorRes.data?.calendar || {};
  const calendars = items.map(item => ({
    id: item.id,
    summary: item.summary,
    colorId: item.colorId || null,
    backgroundColor:
      (item.backgroundColor || colorPalette[item.colorId]?.background || null)?.toLowerCase() ||
      null,
    syncToken: null,
  }));
  return calendars;
}

async function fetchPages(client, calendar, syncToken, { recovering = false } = {}) {
  const params = { calendarId: calendar.id, singleEvents: true, maxResults: 2500 };
  if (syncToken) params.syncToken = syncToken;
  const events = [];
  const deletedIds = [];
  let pageToken;
  while (true) {
    const { data } = await client.events.list({ ...params, pageToken });
    for (const item of data.items ?? []) {
      if (item.status === 'cancelled') {
        deletedIds.push(item.id);
      } else if (recovering || item.status === 'confirmed') {
        events.push(Event.fromGAPIEvent(item, calendar.id, calendar.summary));
      }
    }
    pageToken = data.nextPageToken;
    if (!pageToken) return { events, deletedIds, nextToken: data.nextSyncToken };
  }
}

async function fetchCalendarChanges(client, calendar) {
  const previousToken = calendar.syncToken ?? null;
  try {
    const page = await fetchPages(client, calendar, previousToken);
    return { calendar, previousToken, ...page };
  } catch (err) {
    if (err.code !== 410 || !previousToken) throw err;
    // Discard partial deltas. Only replace this calendar after a complete resync.
    const page = await fetchPages(client, calendar, null, { recovering: true });
    if (!page.nextToken) throw new Error('Missing sync token after full calendar refresh');
    return { calendar, previousToken, ...page, replace: true };
  }
}

export async function syncEvents(auth, calendars) {
  const client = createCalendarClient({ version: 'v3', auth });
  const changes = await Promise.all(calendars.map(calendar => fetchCalendarChanges(client, calendar)));
  await applyEventSync(changes);
}

export async function fetchEventsForExport(auth, calendars, startDate, endDate) {
  const client = createCalendarClient({ version: 'v3', auth });
  const day = 24 * 60 * 60 * 1000;
  // The API interprets all-day boundaries in each calendar's time zone.
  // Widen the UTC date range, then filter by start date when formatting.
  const timeMin = new Date(Date.parse(`${startDate}T00:00:00Z`) - day).toISOString();
  const timeMax = new Date(Date.parse(`${endDate}T00:00:00Z`) + 2 * day).toISOString();
  const eventsByCalendar = await Promise.all(calendars.map(async ({ id, summary }) => {
    const events = [];
    let pageToken;
    do {
      const { data } = await client.events.list({
        calendarId: id,
        singleEvents: true,
        showDeleted: false,
        timeMin,
        timeMax,
        pageToken,
      });
      for (const event of data.items ?? []) {
        if (event.status !== 'cancelled' && event.start && event.end) {
          events.push(Event.fromGAPIEvent(event, id, summary));
        }
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
    return events;
  }));
  return eventsByCalendar.flat();
}

export async function refreshCalendarList(auth, { subscribeNewCalendars = false } = {}) {
  const calendars = await fetchCalendars(auth);
  await insertCalendarListToDatabase(calendars, {
    replaceMissing: true,
    defaultSubscription: subscribeNewCalendars,
  });
  return calendars;
}

export async function initializeCalendars(auth) {
  const hasCache = fs2.existsSync('./db/Gcal.db') && (await hasCalendarListCache());
  if (!hasCache) {
    await refreshCalendarList(auth, { subscribeNewCalendars: true });
  } else {
    // A previous first run may have saved the list before creating Events.
    await insertEventsToDatabase([]);
  }
  return fetchCalendarsFromDatabase();
}

export async function initializeEvents(auth, calendars) {
  console.log('Fetching events...');
  await syncEvents(auth, calendars);
  const events = await fetchEventsFromDatabase(calendars);
  return events;
}

export async function fetchSelectedEventsFromDatabase(calendars, startDate, endDate) {
  const events = await fetchEventsFromDatabase(calendars);
  const selectedEvents = events.filter(
    event => event.start >= convertToDateTime(startDate) && event.end <= convertToDateTime(endDate)
  );
  return selectedEvents;
}
