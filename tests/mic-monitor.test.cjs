const test = require('node:test');
const assert = require('node:assert/strict');

async function fixture() {
  const { createMicMonitorPlayback } = await import('../client/src/utils/micMonitor.mjs');
  const elements = [];
  const track = { kind: 'audio', readyState: 'live', enabled: true, stopCalls: 0, stop() { this.stopCalls++; } };
  const monitor = createMicMonitorPlayback({
    createAudio: () => { const element = { volume: 1, paused: true, srcObject: null,
      async play() { this.paused = false; }, pause() { this.paused = true; }, async setSinkId(id) { this.sinkId = id; } }; elements.push(element); return element; },
    createStream: tracks => ({ getTracks: () => tracks })
  });
  return { monitor, elements, track };
}

test('mic preview volume and stopping never change or stop the outgoing track', async () => {
  const { monitor, elements, track } = await fixture();
  assert.equal(await monitor.start(track, { volume: 35, sinkId: 'headphones' }), true);
  assert.equal(elements[0].srcObject.getTracks()[0], track);
  assert.equal(elements[0].sinkId, 'headphones');
  assert.equal(elements[0].volume, .35);
  monitor.setVolume(0); assert.equal(elements[0].volume, 0);
  monitor.setVolume(80); assert.equal(elements[0].volume, .8);
  monitor.stop(); assert.equal(elements[0].srcObject, null); assert.equal(elements[0].paused, true);
  assert.equal(track.enabled, true); assert.equal(track.stopCalls, 0); assert.equal(track.readyState, 'live');
});

test('replacing the preview source detaches the old player without stopping either mic track', async () => {
  const { monitor, elements, track } = await fixture();
  const next = { ...track };
  await monitor.start(track); await monitor.start(next);
  assert.equal(elements[0].srcObject, null);
  assert.equal(elements[1].srcObject.getTracks()[0], next);
  assert.equal(track.stopCalls, 0); assert.equal(next.stopCalls, 0);
  monitor.stop();
});

test('closing during pending output selection cannot start playback later', async () => {
  const { createMicMonitorPlayback } = await import('../client/src/utils/micMonitor.mjs');
  let finishSink; let playCalls = 0;
  const element = { pause() {}, srcObject: null, setSinkId: () => new Promise(resolve => { finishSink = resolve; }), play: async () => { playCalls++; } };
  const monitor = createMicMonitorPlayback({ createAudio: () => element, createStream: tracks => tracks });
  const starting = monitor.start({ kind: 'audio', readyState: 'live' }, { sinkId: 'headphones' });
  monitor.stop(); finishSink(); assert.equal(await starting, false); assert.equal(playCalls, 0); assert.equal(element.srcObject, null);
});

test('playback failure releases its output and rejects without touching the mic', async () => {
  const { createMicMonitorPlayback } = await import('../client/src/utils/micMonitor.mjs');
  const track = { kind: 'audio', readyState: 'live', enabled: true };
  const element = { srcObject: null, pause() {}, play: async () => { throw Error('Output unavailable'); } };
  const monitor = createMicMonitorPlayback({ createAudio: () => element, createStream: tracks => tracks });
  await assert.rejects(monitor.start(track), /Output unavailable/);
  assert.equal(element.srcObject, null); assert.equal(track.enabled, true);
});

for (const name of ['SecurityError', 'NotFoundError', 'NotAllowedError', 'AbortError']) {
  test(`unavailable output (${name}) falls back to the system default without changing the mic`, async () => {
    const { createMicMonitorPlayback } = await import('../client/src/utils/micMonitor.mjs');
    const elements = [];
    const track = { kind: 'audio', readyState: 'live', enabled: true };
    const monitor = createMicMonitorPlayback({
      createStream: tracks => ({ getTracks: () => tracks }),
      createAudio: () => {
        const element = { paused: true, srcObject: null, volume: 1, sinkRequests: [],
          pause() { this.paused = true; }, async play() { this.paused = false; },
          async setSinkId(id) { this.sinkRequests.push(id); throw Object.assign(Error('Output unavailable'), { name }); } };
        elements.push(element); return element;
      },
    });
    assert.equal(await monitor.start(track, { sinkId: 'disconnected-headphones', volume: 42 }), true);
    assert.equal(monitor.usedDefaultOutput, true);
    assert.equal(elements[0].srcObject, null);
    assert.equal(elements[0].paused, true);
    assert.deepEqual(elements[1].sinkRequests, []);
    assert.equal(elements[1].volume, .42);
    assert.equal(elements[1].paused, false);
    assert.equal(elements[1].srcObject.getTracks()[0], track);
    monitor.setVolume(0); assert.equal(elements[1].volume, 0);
    monitor.stop(); assert.equal(elements[1].srcObject, null);
    assert.equal(track.enabled, true); assert.equal(track.readyState, 'live');
  });
}

test('closing during a rejected output selection does not start a fallback player', async () => {
  const { createMicMonitorPlayback } = await import('../client/src/utils/micMonitor.mjs');
  let rejectSink; let created = 0;
  const monitor = createMicMonitorPlayback({
    createStream: tracks => tracks,
    createAudio: () => { created++; return { pause() {}, srcObject: null,
      setSinkId: () => new Promise((resolve, reject) => { rejectSink = reject; }),
      play: async () => { throw Error('Must never play'); } }; },
  });
  const pending = monitor.start({ kind: 'audio', readyState: 'live' }, { sinkId: 'old-output' });
  monitor.stop(); rejectSink(Object.assign(Error('Output denied'), { name: 'SecurityError' }));
  assert.equal(await pending, false); assert.equal(created, 1);
});
