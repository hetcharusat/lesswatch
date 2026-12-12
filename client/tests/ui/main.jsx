import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Camera } from 'lucide-react';
import { ChatSidebar } from '../../src/components/ChatSidebar';
import { PoufPlayer } from '../../src/components/PoufPlayer';
import { SharedBrowserToolbar } from '../../src/components/SharedBrowserToolbar';
import { installIdleSurface } from '../../src/utils/idleSurface.mjs';
import '../../src/styles/pink.css';

const initial = Array.from({ length: 65 }, (_, i) => ({ id: String(i), text: `Fixture message ${i + 1}. Reading the conversation together.`,
  sender: i % 2 ? 'Alex' : 'Sam', timestamp: Date.now() + i * 1000 }));

function Fixture() {
  const [messages, setMessages] = useState(initial);
  const [open, setOpen] = useState(new URLSearchParams(location.search).get('chat') !== '0');
  const [revealed, setRevealed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [playerVisible, setPlayerVisible] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const append = (sender = 'Alex', extra = {}) => setMessages(old => [...old, { id: crypto.randomUUID(), sender, text: 'New fixture message', timestamp: Date.now(), ...extra }]);
  window.uiFixture = {
    append, setOpen, setFullscreen, setPlayerVisible, setNarrow,
    cappedAppend: () => setMessages(old => [...old.slice(1), { id: crypto.randomUUID(), sender: 'Alex', text: 'Bounded history message', timestamp: Date.now() }]),
    empty: () => setMessages([]),
    restore: () => setMessages(initial),
  };
  return <main style={{ height: '100dvh', display: 'flex', background: '#120d1a', overflow: 'hidden' }}>
    <section style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
      <SharedBrowserToolbar mode="interact" ready busy={false} fullscreen={fullscreen} revealed={revealed} onRevealChange={setRevealed}
        onModeChange={() => {}} onReload={() => {}} onReset={() => {}} onFullscreen={() => setFullscreen(v => !v)} onStop={() => {}}
        cameraControl={<button className="wt-webcam-hidden-trigger neko-toolbar-button is-toolbar" aria-label="Show cameras (2)"><Camera size={13}/><span className="wt-webcam-hidden-count">2</span></button>} />
      {playerVisible ? <div style={{ flex: 1, minHeight: 0 }}><PoufPlayer url="/tests/ui/fixture.mp4" title="Local regression fixture" isPlaying /></div>
        : <div style={{ padding: 24, color: '#f9a8d4' }}>Local regression fixture - synthetic chat, no production connection</div>}
    </section>
    {open && <div style={{ height: narrow ? 450 : '100%', width: 300 }}><ChatSidebar messages={messages} currentProfile={{ name: 'Sam' }}
      onClose={() => setOpen(false)} onSendMessage={(text, image) => append('Sam', { text, image })}/></div>}
  </main>;
}

window.installIdleSurface = installIdleSurface;
createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
