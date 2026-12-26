import blessed from 'blessed';

import { splitDateTimeIntoDateAndTime } from '../utils/dateUtils.js';

export function createLogTable(screen) {
  var logTable = blessed.log({
    top: '80%',
    left: '50%',
    width: '50%',
    height: '22%',
    tags: true,
    border: { type: 'line', fg: 'cyan' },
    scrollable: true,
    style: {
      fg: 'green',
    },
    label: 'Gcal.js Log',
  });
  screen.append(logTable);
  return (logTable);;
}

// blessed の list は画面外の行も毎回 render する。予定一覧は 1 行 1 項目で、
// ラベル以外の子要素は items と同じ順序なので、描画中だけ表示範囲に限定する。
function createScheduleList(options) {
  const list = blessed.list(options);
  const render = list.render;
  // 標準のラベルは scrollTo 内の scroll 通知ごとに画面全体を再描画する。
  // キー操作側の描画時に位置だけ合わせる。
  list.off('scroll', list._labelScroll);
  list.render = function () {
    if (this.hidden) return render.call(this);
    const children = this.children;
    const first = this.childBase;
    const count = Math.max(0, this.height - this.iheight);
    this._label.position.top = first - (this.screen.autoPadding ? this.itop : 0);
    this.children = [this._label, ...this.items.slice(first, first + count)];
    try {
      return render.call(this);
    } finally {
      this.children = children;
    }
  };
  return list;
}

export function createLeftTable(screen) {
  const leftTable = createScheduleList({
    keys: true,
    fg: 'white',
    tags: true,
    selectedFg: 'white',
    selectedBg: 'blue',
    interactive: true,
    label: 'Upcoming Events',
    top: 0,
    left: 0,
    width: '50%',
    height: '100%',
    border: { type: 'line', fg: 'cyan' },
    columnSpacing: 2,
    style: {
      header: { bold: true },
    },
  });
  screen.append(leftTable);
  //setupVimKeysForNavigation(leftTable, screen, null);
  return leftTable;
}

export function createEventTable(screen) {
  const eventTable = createScheduleList({
    hidden: true,
    keys: true,
    fg: 'white',
    tags: true,
    selectedFg: 'white',
    selectedBg: 'blue',
    interactive: true,
    label: 'Current Events',
    top: 0,
    left: '50%',
    width: '50%',
    height: '100%',
    border: { type: 'line', fg: 'cyan' },
    columnSpacing: 2,
    style: {
      header: { bold: true },
    },
  });
  screen.append(eventTable);
  return eventTable;
}

export function createLastYearTable(screen) {
  const lastYearTable = createScheduleList({
    hidden: true,
    keys: true,
    fg: 'white',
    tags: true,
    selectedFg: 'white',
    selectedBg: 'blue',
    interactive: true,
    label: 'Last Year Events',
    top: 0,
    left: '50%',
    width: '50%',
    height: '100%',
    border: { type: 'line', fg: 'yellow' },
    columnSpacing: 2,
    style: {
      header: { bold: true },
    },
  });
  screen.append(lastYearTable);
  return lastYearTable;
}

export function createEventDetailTable(screen) {
  const eventDetailTable = blessed.list({
    hidden: true,
    keys: true,
    fg: 'white',
    tags: true,
    selectedFg: 'white',
    interactive: true,
    label: 'Event Details',
    top: '10%',
    left: 'center',
    width: '50%',
    height: '40%',
    border: { type: 'line', fg: 'cyan' },
    columnSpacing: 2,
    style: {
      header: { bold: true },
    },
  });
  screen.append(eventDetailTable);
  return eventDetailTable;
}

export function updateEventDetailTable(eventDetailTable, event) {
  if (!event) {
    eventDetailTable.setItems(['No event selected']);
    return;
  }

  if (event.isTask && event.isTask()) {
    const due = event.due ? splitDateTimeIntoDateAndTime(event.due) : null;
    const details = [
      `Title: ${event.title || ''}`,
      `Type: ${event.getDisplayType ? event.getDisplayType() : 'Task'}`,
      `Status: ${event.isCompleted && event.isCompleted() ? 'Completed' : 'Needs Action'}`,
      `Due: ${due ? due.date : 'No due date'}`,
      `Task List: ${event.taskListName || ''}`,
      '',
      'Notes:',
      `${event.notes || ''}`,
    ];

    eventDetailTable.setItems(details);
    return;
  }

  const { date: startDate, time: startTime } = splitDateTimeIntoDateAndTime(event.start);
  const { date: endDate, time: endTime } = splitDateTimeIntoDateAndTime(event.end);

  const details = [
    `Title: ${event.summary || ''}`,
    `Type: ${event.getDisplayType ? event.getDisplayType() : (event.itemType || 'Event')}`,
    `Date: ${startDate}`,
    `Start Time: ${startTime}`,
    `End Time: ${endTime}`,
    `Calendar: ${event.calendarName || ''}`,
    '',
    'Description:',
    `${event.description || ''}`
  ];

  eventDetailTable.setItems(details);
}
