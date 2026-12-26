import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const originalDir = process.cwd();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcal-tasks-'));
process.chdir(tempDir);
after(() => {
  process.chdir(originalDir);
  fs.rmSync(tempDir, { recursive: true, force: true });
});
fs.mkdirSync('db');
fs.writeFileSync('setting.json', JSON.stringify({ tasksEnabled: true }));
const { fetchTaskLists, fetchTasks, initializeTasks } = await import('../src/services/taskService.js');
const { fetchTasksFromDatabase } = await import('../src/services/databaseService.js');

test('task selection and sync follow all list pages and paginate each list independently', async () => {
  const lists = [{ id: 'a', title: 'Home' }, { id: 'b', title: 'Work' }];
  const auth = {
    async request({ url, params }) {
      const { pathname } = new URL(url);
      const { pageToken } = params;
      if (pathname.endsWith('/users/@me/lists')) {
        if (!pageToken) return { data: { items: [lists[0]], nextPageToken: 'more' } };
        assert.equal(pageToken, 'more');
        return { data: { items: [lists[1]] } };
      }
      const id = pathname.split('/').at(-2);
      assert.equal(params.showCompleted, true);
      assert.equal(params.showHidden, true);
      assert.equal(params.showDeleted, false);
      if (!pageToken) return { data: { items: [{ id: id + '1' }], nextPageToken: id } };
      assert.equal(pageToken, id);
      return { data: { items: [{ id: id + '2' }] } };
    },
  };
  assert.deepEqual(await fetchTaskLists(auth), lists);
  const tasks = await fetchTasks(auth);
  assert.deepEqual(tasks.map(task => [task.id, task.taskListName]), [
    ['a1', 'Home'], ['a2', 'Home'], ['b1', 'Work'], ['b2', 'Work'],
  ]);
});

test('a later page failure leaves the cached tasks intact, even after an empty page', async () => {
  const auth = {
    async request({ url, params }) {
      if (String(url).endsWith('/users/@me/lists')) return { data: { items: [{ id: 'a' }] } };
      if (params.pageToken) throw new Error('Failed second page');
      return { data: { nextPageToken: 'more' } };
    },
  };
  await initializeTasks({ request: async () => ({ data: { items: [{ id: 'cached' }] } }) });
  await assert.rejects(initializeTasks(auth), /Failed second page/);
  assert.deepEqual((await fetchTasksFromDatabase()).map(task => task.id), ['cached']);
});
