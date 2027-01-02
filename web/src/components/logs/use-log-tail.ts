import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

type Frame = { lines: string[]; size: number; copyContent?: string };

// The live window rolls over, then the final response can prepend older history.
// Find the longest suffix of the old tail anywhere in the new frame. Scanning
// backwards with a prefix table keeps repeated log messages linear.
function appended(previous: string[], next: string[]) {
  const end = next.length - Number(next.at(-1) === '');
  const before = previous.length - Number(previous.at(-1) === '');
  if (!end || !before) return end;
  if (end >= before && previous.every((line, i) => i >= before || line === next[i]))
    return end - before;
  const overlap = Math.min(before, end);
  const tail = previous.slice(before - overlap, before).reverse();
  const prefix = new Uint32Array(overlap);
  let match = 0;
  for (let i = 1; i < overlap; i++) {
    while (match && tail[i] !== tail[match]) match = prefix[match - 1];
    if (tail[i] === tail[match]) match++;
    prefix[i] = match;
  }
  match = 0;
  let longest = 0;
  let added = end;
  for (let i = end - 1; i >= 0; i--) {
    while (match && next[i] !== tail[match]) match = prefix[match - 1];
    if (next[i] === tail[match]) match++;
    if (match > longest) {
      longest = match;
      added = end - i - match;
      if (match === overlap) break;
    }
  }
  return added;
}

export function useLogTail(
  incoming: Frame,
  follow: boolean,
  onFollowChange: ((active: boolean) => void) | undefined,
  search: string,
  reset: boolean,
) {
  const [snapshot, setSnapshot] = useState<Frame>();
  const [unread, setUnread] = useState(0);
  const previous = useRef(incoming.lines);
  const previousSearch = useRef(search);
  const wasFollowing = useRef(follow);

  function resume() {
    setSnapshot(undefined);
    setUnread(0);
    onFollowChange?.(true);
  }
  function pause() {
    if (!follow || snapshot) return;
    setSnapshot(incoming);
    onFollowChange?.(false);
  }

  const resetTail = useEffectEvent(resume);
  useLayoutEffect(() => {
    const restarted = follow && !wasFollowing.current;
    wasFollowing.current = follow;
    if (snapshot) {
      if (restarted || reset || previousSearch.current !== search) resetTail();
      else if (previous.current !== incoming.lines) {
        const added = appended(previous.current, incoming.lines);
        if (added) setUnread((count) => count + added);
      }
    }
    previous.current = incoming.lines;
    previousSearch.current = search;
  }, [follow, incoming.lines, snapshot, reset, search]);

  return {
    ...(snapshot ?? incoming),
    pausedByScroll: !!snapshot,
    unread,
    pause,
    resume,
  };
}
