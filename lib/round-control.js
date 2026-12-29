'use strict';
const bank = require('./bank');
const awards = require('./awards');

// Called after authentication. Only the stop operation commits a new result.
function control(slug, game, body, drawingNow, rollPool, computeDraw) {
  const { action } = body;
  const fail = (error, status = 409) => ({ status, data: { ok: false, error } });
  const ok = (data = {}) => ({ status: 200, data: { ok: true, ...data } });
  const rolling = drawingNow();
  if (action === 'resume') {
    if (game.phase !== 'paused') return fail('not_paused');
    game.resume();
    return ok();
  }
  if (action === 'draw') return fail('use_draw_start', 400);
  if (action === 'drawStop' || action === 'drawCancel') {
    if (!rolling) return fail('not_drawing', 400);
    if (body.drawingAt != null && body.drawingAt !== rolling.at) return fail('stale_control');
    if (action === 'drawCancel') {
      game.drawing = null;
      return ok();
    }
    if (bank.winnersOf(slug).some(w => w.claimedAt)) return fail('claimed');
    const next = computeDraw();
    if (!awards.recordWinners(slug, next)) return fail('save_failed', 503);
    game.drawn = next;
    game.drawing = null;
    return ok({ drawn: next });
  }
  if (rolling) return fail('drawing');
  if (action === 'drawStart') {
    if (game.phase !== 'ended') return fail('not_ended');
    if (game.drawn && body.replaceAt !== game.drawn.at) return fail('confirm_redraw');
    if (bank.winnersOf(slug).some(w => w.claimedAt)) return fail('claimed');
    const poolNames = rollPool();
    if (!poolNames.length) return fail('no_participants');
    game.drawing = { at: Date.now(), poolNames };
    return ok({ drawing: game.drawing });
  }
  if (action === 'start' || action === 'reset') {
    if (action === 'start' && game.phase !== 'idle') return fail('reset_required');
    if (!bank.replaceWinners(slug, [])) return fail('save_failed', 503);
  }
  return null;
}
module.exports = control;
