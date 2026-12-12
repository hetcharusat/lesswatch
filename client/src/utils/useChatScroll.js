import { useLayoutEffect, useRef, useState } from 'react';

// Follow the conversation until the reader deliberately moves into history.
// Content/viewport resize observations cover GIFs, wrapping and drawer animation.
export function useChatScroll({ visible, messages, currentProfile, onMarkSeen }) {
  const feedRef = useRef(null);
  const contentRef = useRef(null);
  const followingRef = useRef(true);
  const previousRef = useRef(null);
  const seenRef = useRef(onMarkSeen);
  seenRef.current = onMarkSeen;
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [newMessageCount, setNewMessageCount] = useState(0);

  const jumpToLatest = () => {
    followingRef.current = true;
    setAwayFromLatest(false);
    setNewMessageCount(0);
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
    seenRef.current?.();
  };

  const handleFeedScroll = () => {
    const feed = feedRef.current;
    if (!feed) return;
    const near = feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 120;
    followingRef.current = near;
    setAwayFromLatest(!near);
    if (near) {
      setNewMessageCount(0);
      seenRef.current?.();
    }
  };

  useLayoutEffect(() => {
    if (!visible) { previousRef.current = null; return; }
    jumpToLatest();
    const feed = feedRef.current;
    const content = contentRef.current;
    if (!feed || !content) return;
    let frame;
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (followingRef.current) feed.scrollTop = feed.scrollHeight;
      });
    };
    const observer = new ResizeObserver(settle);
    observer.observe(feed);
    observer.observe(content);
    settle();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [visible]);

  useLayoutEffect(() => {
    if (!visible) return;
    const last = messages.at(-1);
    const previous = previousRef.current;
    previousRef.current = { last, count: messages.length };
    if (!previous || !last) { jumpToLatest(); return; }
    // Comparing the tail also handles the server's bounded history: a new
    // message can replace the oldest entry without changing array length.
    const changed = last.id != null && previous.last?.id != null
      ? last.id !== previous.last.id : last !== previous.last;
    if (!changed) return;
    const name = (currentProfile?.name || currentProfile?.username || '').toLowerCase();
    const own = name && (last.sender || '').toLowerCase() === name;
    if (followingRef.current || own) jumpToLatest();
    else {
      setAwayFromLatest(true);
      const oldTail = messages.findIndex(message => message === previous.last || (message.id != null && message.id === previous.last?.id));
      const added = oldTail >= 0 ? messages.slice(oldTail + 1) : messages.slice(-Math.max(1, messages.length - previous.count));
      setNewMessageCount(count => count + added.filter(message => !message.isSystem).length);
    }
  }, [visible, messages, currentProfile?.name, currentProfile?.username]);

  return { feedRef, contentRef, handleFeedScroll, jumpToLatest, awayFromLatest, newMessageCount };
}
