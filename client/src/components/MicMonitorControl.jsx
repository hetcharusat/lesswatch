import React, { useEffect, useRef, useState } from 'react';
import { Headphones } from 'lucide-react';
import { createMicMonitorPlayback } from '../utils/micMonitor.mjs';
import './MicMonitorControl.css';

export function MicMonitorControl({ connected, muted, getTrack, sinkId = '' }) {
  const [enabled, setEnabled] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const [defaultOutput, setDefaultOutput] = useState(false);
  const [volume, setVolume] = useState(() => {
    try {
      const saved = localStorage.getItem('wt_mic_monitor_volume');
      const value = saved === null ? 35 : Number(saved);
      return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 35;
    } catch { return 35; }
  });
  const volumeRef = useRef(volume);
  const getTrackRef = useRef(getTrack);
  const playbackRef = useRef(null);
  getTrackRef.current = getTrack;
  volumeRef.current = volume;

  useEffect(() => {
    if (!connected) { setEnabled(false); setError(''); }
  }, [connected]);

  useEffect(() => {
    if (!enabled || !connected || muted) { setWaiting(false); setDefaultOutput(false); return; }
    const playback = createMicMonitorPlayback();
    playbackRef.current = playback;
    let cancelled = false;
    let currentTrack = null;
    const updateTrack = () => {
      const track = getTrackRef.current?.();
      if (!track || track.readyState === 'ended') {
        if (currentTrack) { playback.stop(); currentTrack = null; }
        setWaiting(true);
        return;
      }
      if (track === currentTrack) return;
      currentTrack = track;
      setWaiting(true);
      playback.start(track, { volume: volumeRef.current, sinkId }).then(playing => {
        if (!cancelled && currentTrack === track && playing) {
          setWaiting(false); setError(''); setDefaultOutput(playback.usedDefaultOutput);
        }
      }).catch(error => {
        if (!cancelled && currentTrack === track) {
          setWaiting(false); setEnabled(false);
          const name = error?.name || 'PlaybackError';
          setError(name === 'NotAllowedError'
            ? 'Your browser blocked audio playback. Click Listen again to allow the preview.'
            : name === 'NotSupportedError'
              ? 'Your browser could not play the current mic signal. Turn your mic off and on, then try again.'
              : `Mic preview failed (${name}). Try Listen again or switch your audio output.`);
        }
      });
    };
    updateTrack();
    // Mic/device/filter replacements update a ref rather than React state.
    // Observe only while previewing, and reattach without touching the sender.
    const timer = setInterval(updateTrack, 250);
    return () => {
      cancelled = true; clearInterval(timer); playback.stop();
      if (playbackRef.current === playback) playbackRef.current = null;
    };
  }, [enabled, connected, muted, sinkId]);

  useEffect(() => {
    playbackRef.current?.setVolume(volume);
    try { localStorage.setItem('wt_mic_monitor_volume', String(volume)); } catch { }
  }, [volume]);

  return <div className="vs-card mic-monitor-control">
    <div className="mic-monitor-heading">
      <div className="vs-sec-title"><Headphones size={14} aria-hidden="true"/><span>Hear myself</span></div>
      <button type="button" className={`vs-action-btn mic-monitor-toggle ${enabled ? 'is-listening' : ''}`}
        disabled={!connected} aria-pressed={enabled} aria-label={enabled ? 'Stop mic preview' : 'Hear myself'}
        onClick={() => { setError(''); setEnabled(value => !value); }}>
        {enabled ? 'Stop preview' : 'Listen'}
      </button>
    </div>
    <p className="mic-monitor-description" role="status">{!connected ? 'Turn your microphone on to preview its processed sound.'
      : enabled && muted ? 'Your mic is muted. Unmute to hear the preview.'
      : enabled && waiting ? 'Waiting for your mic signal…'
      : enabled && defaultOutput ? 'Listening through your system default output. Your selected device was unavailable.'
      : enabled ? 'Listening locally. Headphones work best.' : 'Check your processed mic sound through your own output.'}</p>
    <div className="mic-monitor-volume"><label htmlFor="mic-monitor-volume">Preview volume</label><output htmlFor="mic-monitor-volume">{volume}%</output></div>
    <input id="mic-monitor-volume" type="range" min="0" max="100" step="1" value={volume}
      disabled={!enabled} aria-label="Mic preview volume" className="vs-range" style={{ '--pct': `${volume}%` }}
      onChange={event => setVolume(Number(event.target.value))}/>
    <p className="mic-monitor-note">Only you hear this. Stops when mic settings close.</p>
    {error && <p className="mic-monitor-error" role="alert">{error}</p>}
  </div>;
}
