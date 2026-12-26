import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import blessed from 'blessed';
import '../src/utils/datePrototype.js';
import { createLayout } from '../src/ui/layout.js';
import { jumpCommand } from '../src/commands/jump.js';
import { findCommand } from '../src/commands/find.js';
import { updateEventsAndUI } from '../src/ui/tableUpdater.js';

test('cursor navigation renders only visible rows after refresh and find', t => {
  const output = Object.assign(new PassThrough(), { columns: 140, rows: 30, isTTY: true });
  output.resume();
  const original = blessed.screen;
  t.mock.method(blessed, 'screen', options => original({
    ...options, input: new PassThrough(), output, terminal: 'xterm',
  }));

  const monday = new Date();
  monday.setHours(10, 0, 0, 0);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const all = Array.from({ length: 200 }, (_, i) => {
    const start = monday.addDays(Math.floor(i / 2) - 50);
    return { start, end: new Date(+start + 3600000), summary: i % 2 ? 'work' : 'home' };
  });
  const events = [...all];
  const { screen } = createLayout([], events);
  t.after(() => screen.destroy());
  const [list, graph, log] = ['Upcoming Events', 'Filled Time Graph', 'Gcal.js Log']
    .map(label => screen.children.find(child => child.options.label === label));
  const press = name => screen.program.emit('keypress', name, { name, full: name });
  const line = y => screen.lines[y].map(cell => cell[1]).join('');
  let renders = 0;
  screen.on('render', () => renders++);

  function checkMove() {
    const selected = list.selected;
    const children = list.children;
    const offscreen = t.mock.method(list.items[0], 'render');
    renders = 0;
    press('j');
    assert.equal(list.selected, selected + 1);
    assert.equal(renders, 1);
    assert.equal(offscreen.mock.callCount(), 0);
    assert.equal(list.children, children);
    assert.match(line(0), /Upcoming Events/);
    assert.match(line(list.selected - list.childBase + 1), /work/);
    offscreen.mock.restore();
  }

  all.push({ ...all.at(-1) });
  updateEventsAndUI(screen, events, all, list, graph, log, monday, 0, 'refresh');
  const header = graph.ritems[0];
  checkMove();
  press('k');
  press('up');
  assert.notEqual(graph.ritems[0], header);
  press('down');
  assert.equal(graph.ritems[0], header);

  findCommand(screen, events, all, ['work']);
  list.select(50);
  checkMove();
  for (let i = 0; i < 40; i++) press('down');
  assert.equal(list.selected, 91);
  assert.match(line(0), /Upcoming Events/);
  assert.match(line(list.height - 2), /work/);
  assert.equal(list.items.length, 101);
  assert.equal(graph.ritems[0], header);

  const onSelect = t.mock.fn();
  list.on('select', onSelect);
  for (let i = 0; i < 2; i++) {
    jumpCommand(screen, events, all, []);
    press('down');
    press('enter');
    assert.equal(onSelect.mock.callCount(), i + 1);
    assert.equal(onSelect.mock.calls[i].arguments[1], list.selected);
    if (i === 0) findCommand(screen, events, all, []);
  }
  const currentWeek = graph.ritems[0];
  for (let i = 0; i < 16; i++) press('j');
  assert.notEqual(graph.ritems[0], currentWeek);
});
