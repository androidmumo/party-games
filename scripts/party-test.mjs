import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setImmediate as flush, setTimeout as sleep } from 'node:timers/promises';

const restart = process.argv[2];
if (!restart) process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'party-regression-'));
Object.assign(process.env, {
  STAGE_KEY: 'test', SHAKE_KEY: '', AVG23_KEY: '', MINORITY_KEY: '', XINDONG_KEY: '',
  MINORITY_ROUNDS: '1', MINORITY_BOTS: '0', MINORITY_ROUND_MS: '10000', MINORITY_REVEAL_MS: '20',
  SHAKE_MS: '30000', AVG23_ROUNDS: '1', AVG23_SUBMIT_MS: '6000', AVG23_REVEAL_MS: '5000',
  XINDONG_ANSWER_MS: '4000', XINDONG_SLOT_MS: '6000',
});
const { request } = await import('./local-request.mjs');
const call = async (path, body) => (await request('/api/' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json();
const ctl = (slug, action, options) => call(slug + '/control', { action, key: 'test', ...options });
const board = slug => call(slug + (slug === 'minority' ? '/screen' : '/board'));
const enter = (slug, code) => call(slug + '/join', { code, fromLobby: true });
const venue = (action, fields) => call('venue', { key: 'test', action, ...fields });
if (restart === 'archive') {
  const rows = (await venue('winners')).rows;
  assert.equal(rows.length, 50);
  assert.ok(rows.every(w => w.archived));
  assert.equal(rows.filter(w => w.claimedAt).length, 1);
  process.exit(0);
}
if (restart) {
  const state = await board(restart);
  if (process.argv[3] === 'ended') {
    assert.equal(state.phase, 'ended');
    assert.equal(state.drawn.at, Number(process.argv[4]));
  } else {
    assert.equal(state.phase, 'paused');
    assert.ok(state.pausedAt);
    assert.ok((await ctl(restart, 'resume')).ok);
    const after = await board(restart);
    assert.ok(['playing', 'voting'].includes(after.phase));
    assert.equal(after.joined, state.joined);
    if (restart === 'shake') assert.equal(after.total, 5000);
    if (restart === 'minority') assert.equal(after.votedCount, 500);
    if (restart === 'avg23') assert.equal(after.submittedNow, 500);
    if (restart === 'xindong') assert.equal(after.answeredNow, 500);
  }
  process.exit(0);
}
function reboot(...args) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { timeout: 8000 });
}

const clock = Date.now;
let now = clock();
Date.now = () => now;
try {
  assert.equal((await request('/')).headers.get('location'), '/party/');
  assert.equal((await request('/vendor/qrcode.js')).status, 200);
  assert.equal((await request('/party/game/shake/api.js')).status, 404);
  const health = await (await request('/api/health')).json();
  assert.deepEqual(health.apps.sort(), ['avg23', 'minority', 'shake', 'xindong']);
  const lobby = await (await request('/party/')).text();
  assert.match(lobby, /游戏大厅/);
  assert.match(lobby, /羊年大吉/);
  assert.equal((await request('/shared/ram.svg')).status, 200);
  assert.doesNotMatch(lobby, /screen-audio|fullscreen/);
  const stage = await call('stage');
  assert.equal(stage.prizes, undefined);
  assert.equal((await call('stage?lobby')).roster, false);
  const totals = {};
  for (const { slug } of stage.games) {
    const preview = await call('stage?lobby=' + slug);
    totals[slug] = preview.prizes.reduce((sum, item) => sum + item.count, 0);
    assert.equal(new Set(preview.prizes.map(item => item.name)).size, preview.prizes.length);
  }
  assert.deepEqual(totals, { shake: 8, minority: 14, xindong: 14, avg23: 14 });
  assert.equal((await enter('avg23', 'A')).error, 'stage_changed');
  for (const slug of ['shake', 'minority', 'avg23', 'xindong']) {
    assert.ok((await ctl('stage', 'select', { slug })).ok);
    const a = await enter(slug, 'A');
    assert.equal(a.state.name, 'A');
    assert.equal(a.state.dept, '');
    const b = await enter(slug, 'B');
    assert.ok(a.pid && b.pid && a.pid !== b.pid);
    const restored = await enter(slug, 'A');
    assert.ok(restored.restored && restored.pid === a.pid);
    const players = [a, b, ...await Promise.all(Array.from({ length: 498 }, (_, i) => enter(slug, 'P' + i)))];
    assert.equal(new Set(players.map(p => p.pid)).size, 500);
    const { state } = await ctl(slug, 'start');
    assert.equal(state.joined, 500);
    assert.equal((await ctl(slug, 'start')).error, 'reset_required');
    assert.equal((await ctl(slug, 'drawStart')).error, 'not_ended');
    assert.equal((await ctl('stage', 'select', { slug: slug === 'shake' ? 'minority' : 'shake' })).error, 'stage_busy');
    const saveAndReboot = async () => {
      const api = (await import('../apps/' + slug + '/api.js')).default;
      api.state.checkpoint();
      reboot(slug);
    };
    const { startAt } = state;
    if (slug === 'shake') {
      const send = (count, at = startAt) => call('shake/shake', { pid: a.pid, startAt: at, count });
      assert.equal((await send(1)).error, 'outside_round');
      now = startAt + 1200;
      assert.equal((await send(1, startAt - 1)).error, 'outside_round');
      assert.equal((await send(5000)).error, 'rate_limit');
      await Promise.all(players.map(p => call('shake/shake', { startAt, count: 10, pid: p.pid })));
      assert.equal((await send(3)).count, 10);
      await saveAndReboot();
      now = state.endsAt;
      assert.equal((await send(11)).error, 'not_playing');
      assert.equal((await board(slug)).total, 5000);
    } else if (slug === 'minority') {
      assert.equal(state.roundsPlayed, 1);
      const vote = (p, i, ack = false) => call('minority/vote', { pid: p.pid, round: 1, choice: i % 2 ? 'A' : 'B', ack });
      const legacy = players.slice(250).map((p, i) => vote(p, i));
      const accepted = await Promise.all(players.slice(0, 250).map((p, i) => vote(p, i, true)));
      assert.equal(accepted.length, 250);
      assert.deepEqual(accepted[0], { ok: true, round: 1, choice: 'B' });
      const duplicate = await vote(a, 1, true);
      assert.equal(duplicate.error, 'already_voted');
      assert.equal(duplicate.state.myChoice, 'B');
      const follow = call('minority/me?pid=' + a.pid + '&waitRound=1');
      await flush();
      await saveAndReboot();
      await ctl(slug, 'next');
      assert.equal((await follow).result.tie, true);
      assert.ok((await Promise.all(legacy)).every(x => x.result.tie));
      await sleep(40);
    } else {
      const avg = slug === 'avg23';
      const submit = (pid, ack = false) => call(avg ? 'avg23/pick' : 'xindong/answer',
        avg ? { pid, round: 0, value: 30, ack } : { pid, q: 0, choice: 1, ack });
      now = startAt + (avg ? 6000 : 4000) + 50;
      const legacy = players.slice(250).map(p => submit(p.pid));
      const accepted = await Promise.all(players.slice(0, 250).map(p => submit(p.pid, true)));
      assert.equal(accepted.length, 250);
      assert.deepEqual(accepted[0], avg ? { ok: true, round: 0, value: 30 } : { ok: true, q: 0, choice: 1 });
      const duplicate = await submit(a.pid, true);
      assert.equal(duplicate.error, 'already');
      assert.equal(avg ? duplicate.state.myPick.value : duplicate.state.myChoice, avg ? 30 : 1);
      const path = slug + '/me?pid=' + a.pid + '&result=0';
      assert.equal((await call(path)).result, undefined);
      const follow = avg ? null : call(path + '&wait=1');
      await flush();
      await saveAndReboot();
      now += 250;
      const reveal = await board(slug);
      assert.equal(avg ? reveal.history[0].submitted : reveal.stats[0].answered, 500);
      assert.ok((await Promise.all(legacy)).every(x => x.ok));
      const { result } = await call(path);
      assert.equal(avg ? result.value : result.choice, avg ? 30 : 1);
      if (follow) assert.deepEqual(await follow, { ok: true, ...result });
      assert.equal((await submit(a.pid)).error, 'too_late');
      now = startAt + 40000;
    }
    assert.equal((await board(slug)).phase, 'ended');
    assert.equal((await board(slug)).eligible, 500);
    const finalState = (await call(slug + '/me?pid=' + a.pid)).state;
    if (slug === 'shake') {
      assert.equal(finalState.participants, 500);
      assert.equal(finalState.aheadOf, 0);
    }
    if (slug === 'minority') assert.equal(finalState.personal.votes, 1);
    if (slug === 'xindong') {
      assert.equal(finalState.correctCount, 1);
      assert.ok(Number.isFinite(finalState.fastestMs));
    }
    if (slug === 'avg23') assert.equal(finalState.picks[0].dist, 10);
    const roll = await ctl(slug, 'drawStart');
    assert.ok(roll.drawing);
    assert.equal((await board(slug)).drawn, null);
    assert.equal((await ctl(slug, 'drawStop', { drawingAt: -1 })).error, 'stale_control');
    const { drawn } = await ctl(slug, 'drawStop');
    assert.equal(drawn.stats.eligible, 500);
    assert.equal(drawn.party.length + drawn.podium.length, slug === 'shake' ? 8 : 14);
    assert.equal((await ctl(slug, 'drawStop')).error, 'not_drawing');
    assert.equal((await ctl(slug, 'drawStart')).error, 'confirm_redraw');
    now++;
    assert.ok((await ctl(slug, 'drawStart', { replaceAt: drawn.at })).ok);
    assert.equal((await board(slug)).drawn, null);
    if (slug === 'shake') {
      // Simulate an unwritable destination without touching the user's data.
      const temp = join(process.env.DATA_DIR, 'bank.json.tmp');
      mkdirSync(temp);
      const log = console.error;
      try {
        console.error = () => {};
        assert.equal((await ctl(slug, 'drawStop')).error, 'save_failed');
      } finally { console.error = log; rmSync(temp, { recursive: true }); }
    }
    assert.ok((await ctl(slug, 'drawCancel')).ok);
    assert.deepEqual((await board(slug)).drawn, drawn);
    const csv = await call(slug + '/bank/winners', { key: 'test' });
    assert.equal(csv.csv.split('\n').length, drawn.party.length + drawn.podium.length + 1);
    reboot(slug, 'ended', String(drawn.at));
    console.log('✓', slug, '500 人入场、重启、结算、开奖、取消重抽、导出');
  }
  const data = JSON.parse(readFileSync(join(process.env.DATA_DIR, 'bank.json')));
  assert.equal(Object.values(data.winners).flat().length, 50);
  assert.equal((await venue('winners', { key: 'wrong' })).error, 'bad_key');
  assert.equal((await venue('winners', { keys: { shake: 'wrong' } })).error, 'game_keys');
  const activeRows = (await venue('winners')).rows;
  assert.equal(activeRows.length, 50);
  const winner = activeRows.find(w => w.slug === 'shake');
  const lookup = await venue('lookup', { code: winner.code });
  assert.equal(lookup.games.find(g => g.slug === 'shake').prize, winner.prize);
  assert.match(lookup.games.find(g => g.slug === 'shake').participation, /10 次/);
  const claim = { id: winner.id, claim: true, previous: 0 };
  assert.ok((await venue('claim', claim)).ok);
  assert.equal((await venue('claim', claim)).error, 'stale');
  assert.equal((await ctl('shake', 'drawStart', { replaceAt: winner.at })).error, 'claimed');
  assert.ok((await venue('display', { mode: 'masked' })).ok);
  const view = await call('shake/board?venue');
  assert.equal(view.drawn.party[0].code, undefined);
  assert.match(view.drawn.party[0].name, /\*\*$/);
  assert.equal((await board('shake')).drawn.party[0].code, winner.code);
  assert.ok((await venue('skipReveal', { slug: 'xindong', at: data.draws.xindong.at })).ok);
  assert.equal((await call('xindong/board?venue')).venue.skipAt, data.draws.xindong.at);
  assert.ok((await venue('check')).screenAt);
  for (const slug of Object.keys(data.winners)) {
    assert.ok((await ctl(slug, 'reset')).ok);
    assert.equal((await board(slug)).joined, 0);
  }
  reboot('archive');
  assert.ok((await venue('claim', { id: winner.id, previous: now, claim: false })).ok);
  console.log('✓ 获奖中心、领取冲突、重抽保护、脱敏、跳过动画、重启归档');
  assert.doesNotMatch(lobby, /id="name"/);
  const employee = (code, dept) => call('shake/bank/roster/add', { key: 'test', code, name: '李明', dept });
  assert.ok((await employee('002', '')).ok);
  for (const { slug } of stage.games) {
    const html = await (await request('/party/game/' + slug + '/')).text();
    assert.doesNotMatch(html, /id="(name|dept|table)"/);
    assert.match(html, /id="code"/);
    assert.ok((await employee('A01', '研发部')).ok);
    const register = body => call(slug + '/join', body);
    assert.equal((await register({ name: '游客' })).error, 'need_code');
    assert.equal((await register({ code: '999' })).error, 'not_in_roster');
    const a = await register({ code: ' a01 ', name: '其他人', dept: '其他部门' });
    assert.equal(a.state.name, '李明');
    assert.equal(a.state.dept, '研发部');
    const b = await register({ code: '002', pid: a.pid, dept: '其他部门', table: 'A' });
    assert.equal(b.state.dept, '');
    assert.notEqual(a.pid, b.pid);
    assert.ok((await employee('A01', '财务部')).ok);
    const again = await register({ code: 'A01' });
    assert.equal(again.pid, a.pid);
    assert.equal(again.state.dept, '财务部');
    assert.equal((await board(slug)).joined, 2);
  }
  console.log('✓ 四场工号入场、人员库匹配、同名区分和重新入场');
  const addPrize = (tier, name, count) => call('avg23/bank/prizes/add', { key: 'test', tier, name, count });
  assert.ok((await addPrize('冠军', '定制礼品', 3)).ok);
  assert.ok((await addPrize('参与奖', '礼袋', 5)).ok);
  assert.ok((await addPrize('参与奖', '礼袋', 2)).ok);
  const preview = await call('stage?lobby=avg23');
  assert.equal(preview.prizes.find(p => p.name === '定制礼品').count, 1);
  assert.equal(preview.prizes.find(p => p.name === '礼袋').count, 7);
  assert.equal(preview.prizes.reduce((sum, p) => sum + p.count, 0), 10);
  const consoleHtml = await (await request('/party/console/')).text();
  assert.doesNotMatch(consoleHtml, /<iframe/i);
  const batch = body => call('shake/bank/import', { key: 'test', kind: 'roster', mode: 'replace', ...body });
  const text = '\uFEFF工号,姓名,部门\nA01,张三,研发\nZ01,李四,市场\nz01,李四,产品';
  const plan = await batch({ preview: true, text });
  assert.deepEqual([plan.added, plan.updated, plan.removed, plan.duplicates], [1, 1, 1, 1]);
  assert.equal(plan.sample[1].dept, '产品');
  const readRoster = async () => (await call('minority/bank/data?key=test')).roster;
  assert.equal((await readRoster()).some(p => p.code === 'Z01'), false);
  await employee('Z02', '销售');
  assert.equal((await batch({ text, version: plan.version })).error, 'stale_preview');
  const invalid = await batch({ text: ',王五', preview: true });
  assert.ok(invalid.errors.length);
  assert.equal((await batch({ text: ',王五', version: invalid.version })).error, 'invalid_import');
  assert.equal((await readRoster()).length, 3);
  const append = await batch({ text, mode: 'append', preview: true });
  assert.equal(append.removed, 0);
  assert.equal((await batch({ text, mode: 'append', version: append.version })).count, 4);
  assert.equal((await readRoster()).find(p => p.code === 'Z01').dept, '产品');
  const replace = await batch({ text, preview: true });
  assert.equal((await batch({ text, version: replace.version })).count, 2);
  assert.ok((await batch({ kind: 'prizes', text: '幸运奖,测试,2', preview: true })).errors.length);
  assert.ok((await batch({ kind: 'prizes', text: '参与奖,杯子,-1', preview: true })).errors.length);
  console.log('✓ 单页主持台、只读预览、重复工号、过期保护、追加和覆盖导入');
  const demo = await call('rehearsal', { key: 'test', action: 'enter', size: 50 });
  assert.ok(demo.id);
  const prefix = 'demo/' + demo.id + '/';
  try {
    const res = await request('/api/' + prefix + 'shake/board?venue');
    assert.equal(res.status, 200);
    const simulated = await res.json();
    assert.equal(simulated.joined, 50);
    assert.equal(simulated.venue.rosterCount, 50);
    assert.equal((await call(prefix + 'venue', { key: 'test', action: 'winners' })).rows.length, 0);
    assert.ok((await ctl(prefix + 'shake', 'start')).ok);
    assert.equal((await board('shake')).phase, 'idle');
    assert.equal((await venue('winners')).rows.length, 50);
  } finally {
    await call('rehearsal', { key: 'test', action: 'exit', id: demo.id });
  }
  assert.equal((await call(prefix + 'stage')).error, 'expired');
  console.log('✓ 彩排报名、开局与正式数据隔离，退出后失效');
} finally {
  Date.now = clock;
  rmSync(process.env.DATA_DIR, { recursive: true, force: true });
}
