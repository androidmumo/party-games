'use strict';
const fs = require('node:fs');
const path = require('node:path');
const bank = require('./bank');

// Single-process, local volume. Never persist sockets, timers or uncommitted draws.
function encode(key, value) {
  if (value instanceof Map) return { mapEntries: [...value] };
  if (value instanceof Set) return { setValues: [...value] };
  return value;
}
function decode(key, value) {
  if (Array.isArray(value?.mapEntries)) return new Map(value.mapEntries);
  if (Array.isArray(value?.setValues)) return new Set(value.setValues);
  return value;
}

function attach(slug, game, config, resume) {
  const file = path.join(bank.DATA_DIR, slug + '.round.json');
  const options = () => JSON.stringify(typeof config === 'function' ? config() : config);
  let saved, lastIdleCount = 0;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'), decode);
    if (saved.config !== options() || !(saved.state.players instanceof Map)) {
      throw new Error('场次配置已变化');
    }
    Object.assign(game, saved.state);
    game.drawn = bank.load().draws?.[slug] || null;
    if (!['idle', 'ended'].includes(game.phase)) {
      game.pausedAt = saved.at;
      game.phase = 'paused';
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[场次恢复]', slug, err.message);
  }

  function save() {
    if (game.phase === 'paused') return;
    const { timer, waiters, phaseWaiters, drawing, drawn, ...state } = game;
    try {
      fs.mkdirSync(bank.DATA_DIR, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ config: options(), at: Date.now(), state }, encode));
      fs.renameSync(file + '.tmp', file);
      lastIdleCount = game.players.size;
      game.saveError = false;
    } catch (err) {
      game.saveError = true;
      console.error('[场次保存]', slug, err.message);
    }
  }
  setInterval(() => {
    if (game.phase === 'idle' ? game.players.size !== lastIdleCount : game.phase !== 'ended' || game.saveError) save();
  }, 3000).unref();
  Object.defineProperties(game, {
    checkpoint: { value: save },
    resume: { value() {
      const delay = Date.now() - saved.at;
      game.phase = saved.state.phase;
      delete game.pausedAt;
      for (const k of ['startAt', 'endsAt', 'roundStart', 'roundEnd', 'revealEnd']) {
        if (game[k]) game[k] += delay;
      }
      if (game.lastReport) for (const [pid, at] of game.lastReport) game.lastReport.set(pid, at + delay);
      game.resumedAt = Date.now();
      resume();
      save();
    } },
  });
}
module.exports = attach;
