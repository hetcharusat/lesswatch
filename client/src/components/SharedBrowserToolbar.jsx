import React, { useState } from 'react';
import { Zap, Film, RotateCcw, X, Minimize, Maximize, Power } from 'lucide-react';

export function SharedBrowserToolbar({ mode, busy, ready, fullscreen, revealed, onRevealChange,
  onModeChange, onReload, onReset, onFullscreen, onStop, cameraControl }) {
  const [hasFocus, setHasFocus] = useState(false);
  const hidden = fullscreen && !revealed && !hasFocus;
  return (
    <div className="neko-toolbar" onMouseEnter={() => onRevealChange(true)} onMouseLeave={() => onRevealChange(false)}
      onFocusCapture={() => setHasFocus(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false); }}
      style={{ position: fullscreen ? 'absolute' : 'relative', transform: hidden ? 'translateY(-100%)' : 'translateY(0)',
        opacity: hidden ? 0 : 1, pointerEvents: hidden ? 'none' : 'auto' }}>
      <div className="neko-mode-switch" role="group" aria-label="Shared browser streaming mode" aria-busy={busy}>
        <button type="button" aria-pressed={mode === 'interact'} disabled={!ready || busy} onClick={() => onModeChange('interact')}
          title="720p at 30 fps. Low delay. Click again to reconnect the stream.">
          <Zap size={13} aria-hidden="true" /><span>Interact</span>
        </button>
        <button type="button" aria-pressed={mode === 'watch'} disabled={!ready || busy} onClick={() => onModeChange('watch')}
          title="1080p at 60 fps. Higher quality encoding.">
          <Film size={13} aria-hidden="true" /><span>Watch</span>
        </button>
      </div>
      <span className="neko-toolbar-progress" role="status">{busy ? 'Switching…' : ''}</span>
      <div className="neko-toolbar-actions">
        {cameraControl}
        <button type="button" className="neko-toolbar-button" onClick={onReload} title="Reconnect the viewer without closing browser tabs" aria-label="Reload browser frame">
          <RotateCcw size={14} aria-hidden="true" /><span>Reload</span>
        </button>
        <button type="button" className="neko-toolbar-button" onClick={onReset} title="Close all browser tabs" aria-label="Reset browser tabs">
          <X size={14} aria-hidden="true" /><span>Reset tabs</span>
        </button>
        <button type="button" className="neko-toolbar-button" onClick={onFullscreen} title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} aria-pressed={fullscreen}>
          {fullscreen ? <Minimize size={14} aria-hidden="true" /> : <Maximize size={14} aria-hidden="true" />}<span>{fullscreen ? 'Exit fullscreen' : 'Fullscreen'}</span>
        </button>
        <span className="neko-toolbar-divider" aria-hidden="true" />
        <button type="button" className="neko-toolbar-button neko-toolbar-stop" onClick={onStop} title="Exit and stop the shared browser for everyone" aria-label="Exit and stop shared browser">
          <Power size={14} aria-hidden="true" /><span>Stop browser</span>
        </button>
      </div>
    </div>
  );
}
