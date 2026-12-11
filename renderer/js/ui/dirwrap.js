// Where a list ends.
//
// A direction held down a list stops at its edge (a shelf ends and the focus
// stays on the last item, as on the PS5): the presses a held button keeps
// sending arrive as "repeat" and never go round, so holding a direction can
// not loop over the list again and again. The next press of that same
// direction, once the edge has been reached, starts again from the other end:
// up at the top goes to the bottom, left at the leftmost option goes to the
// rightmost.
//
// `info` is what the input layer hands a handler: { source, repeat }.

// How long reaching an edge is remembered for the next press (ms). Longer than
// a hold's repeat gap, short enough that a press a while later is a normal one.
const MEMORY = 6000;
const edges = new Map(); // `${zone}:${dir}` -> when a press stopped at that edge

/**
 * Call when a move would pass the edge of `zone` in `dir` ('up' 'down' 'left'
 * 'right'). Returns 'wrap' when this press should go to the other end, 'stay'
 * when it stops at the edge (the caller bumps, as before).
 */
export function atEdge(zone, dir, info) {
  const key = `${zone}:${dir}`;
  const now = performance.now();
  const last = edges.get(key) || 0;
  if (!(info && info.repeat) && now - last <= MEMORY) {
    // The edge was just reached: this new press goes round.
    edges.delete(key);
    return 'wrap';
  }
  edges.set(key, now);
  return 'stay';
}

/** The list was rebuilt or left: forget where it ended. */
export function resetEdges(zone) {
  for (const key of edges.keys()) if (key.startsWith(`${zone}:`)) edges.delete(key);
}
