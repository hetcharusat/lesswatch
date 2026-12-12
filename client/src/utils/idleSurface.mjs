// One timer per mounted surface; iframe events do not bubble into its parent.
export function installIdleSurface({ sources, onChange, isBlocked = () => false, delay = 2800 }) {
  let timer;
  let disposed = false;
  let idle = false;
  const setIdle = value => {
    if (idle === value) return;
    idle = value;
    onChange(value);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (disposed) return;
      if (isBlocked()) arm();
      else setIdle(true);
    }, delay);
  };
  const wake = () => { setIdle(false); arm(); };
  const events = ['pointermove', 'pointerdown', 'keydown', 'focusin'];
  for (const source of sources.filter(Boolean)) {
    for (const event of events) source.addEventListener(event, wake, { capture: true, passive: true });
  }
  arm();
  return () => {
    disposed = true;
    clearTimeout(timer);
    for (const source of sources.filter(Boolean)) {
      for (const event of events) source.removeEventListener(event, wake, true);
    }
    setIdle(false);
  };
}
