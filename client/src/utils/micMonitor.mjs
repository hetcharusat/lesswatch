// Playback only: this controller never captures, clones, mutes or stops a mic.
export function createMicMonitorPlayback({ createAudio = () => new Audio(), createStream = tracks => new MediaStream(tracks) } = {}) {
  let audio = null;
  let generation = 0;
  let volume = 35;
  const normalize = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : 35;
  const detach = element => { element.pause(); element.srcObject = null; };

  function stop() {
    generation++;
    if (audio) detach(audio);
    audio = null;
  }

  function setVolume(value) {
    volume = normalize(value);
    if (audio) audio.volume = volume / 100;
  }

  async function start(track, { sinkId = '', volume: requestedVolume = volume } = {}) {
    stop();
    if (!track || track.kind !== 'audio' || track.readyState === 'ended') throw new Error('Microphone signal is unavailable.');
    const operation = generation;
    const element = createAudio();
    audio = element;
    setVolume(requestedVolume);
    element.autoplay = false;
    element.muted = false;
    element.srcObject = createStream([track]);
    try {
      if (sinkId && typeof element.setSinkId === 'function') await element.setSinkId(sinkId);
      if (operation !== generation) { detach(element); return false; }
      await element.play();
      if (operation !== generation) { detach(element); return false; }
      return true;
    } catch (error) {
      if (operation !== generation) { detach(element); return false; }
      stop();
      throw error;
    }
  }

  return { start, stop, setVolume };
}
