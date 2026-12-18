import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MicMonitorControl } from '../../src/components/MicMonitorControl';
import '../../src/styles/pink.css';

// Synthetic signal only: this fixture never requests a microphone or contacts a server.
window.monitorElements = [];
const NativeAudio = window.Audio;
window.Audio = function (...args) {
  const element = new NativeAudio(...args);
  window.monitorElements.push(element);
  return element;
};

function MicMonitorFixture() {
  const [connected, setConnected] = useState(false);
  const [muted, setMuted] = useState(false);
  const [open, setOpen] = useState(true);
  const [sinkId, setSinkId] = useState('');
  const trackRef = useRef(null);
  const signalRef = useRef(null);
  async function connect() {
    const context = new AudioContext();
    await context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = .05;
    const destination = context.createMediaStreamDestination();
    oscillator.connect(gain).connect(destination);
    oscillator.start();
    trackRef.current = destination.stream.getAudioTracks()[0];
    const peer = new RTCPeerConnection({ iceServers: [] });
    const sender = peer.addTrack(trackRef.current);
    signalRef.current = { context, oscillator, destination, sender, peer };
    setConnected(true);
  }
  window.micFixture = {
    connect, setMuted, setOpen, setConnected, setSinkId,
    get track() { return trackRef.current; },
    get sender() { return signalRef.current?.sender; },
    replace() {
      const { context, oscillator, sender } = signalRef.current;
      const destination = context.createMediaStreamDestination();
      oscillator.connect(destination);
      trackRef.current = destination.stream.getAudioTracks()[0];
      return sender.replaceTrack(trackRef.current);
    },
  };
  return <main style={{ minHeight: '100dvh', padding: 18, background: '#17121f', color: '#ffe8f4' }}>
    <h1 style={{ fontSize: 20, marginBottom: 18 }}>Microphone settings</h1>
    <section className="vs949-v1" style={{ position: 'relative', inset: 'auto', transform: 'none', animation: 'none', width: '100%', maxWidth: 410 }}>
      {open && <MicMonitorControl connected={connected} muted={muted} sinkId={sinkId} getTrack={() => trackRef.current}/>}
    </section>
  </main>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><MicMonitorFixture/></React.StrictMode>);
