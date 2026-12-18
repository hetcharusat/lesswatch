// Playback only: this controller never captures, clones, mutes or stops a mic.
export function createMicMonitorPlayback({ createAudio = () => new Audio(), createStream = tracks => new MediaStream(tracks) } = {}) {
  let audio = null;
  let generation = 0;
  let volume = 35;
  let usedDefaultOutput = false;
  const normalize = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) : 35;
  const detach = element => { element.pause(); element.srcObject = null; };

  function stop() {
    generation++;
    if (audio) detach(audio);
    audio = null;
    usedDefaultOutput = false;
  }

  function setVolume(value) {
    volume = normalize(value);
    if (audio) audio.volume = volume / 100;
  }

  async function start(track, { sinkId = '', volume: requestedVolume = volume } = {}) {
    stop();
    if (!track || track.kind !== 'audio' || track.readyState === 'ended') throw new Error('Microphone signal is unavailable.');
    const operation = generation;
    setVolume(requestedVolume);
    const attach = () => {
      const output = createAudio();
      audio = output;
      output.volume = volume / 100;
      output.autoplay = false;
      output.muted = false;
      output.srcObject = createStream([track]);
      return output;
    };
    let element = attach();
    try {
      if (sinkId && typeof element.setSinkId === 'function') {
        try { await element.setSinkId(sinkId); }
        catch {
          if (operation !== generation) { detach(element); return false; }
          // Device IDs can expire or lose permission. A fresh player uses the
          // system default without requesting permission for a specific output.
          detach(element);
          element = attach();
          usedDefaultOutput = true;
        }
      }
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

  return { start, stop, setVolume, get usedDefaultOutput() { return usedDefaultOutput; } };
}
