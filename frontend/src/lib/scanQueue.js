// Очередь принадлежит обходу. Ответ POST может прийти уже после закрытия формы.
export function scanQueue(meterId, scaleVersion, queue, index = 0) {
  let state = { queue, index, saving: false, error: '' };
  const subscribers = new Set();
  return {
    meterId,
    scaleVersion,
    get queue() { return state.queue; },
    get open() { return subscribers.size > 0; },
    snapshot: () => state,
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    update(changes) {
      state = { ...state, ...changes };
      for (const listener of subscribers) listener();
    },
    confirm(localId) {
      const remaining = state.queue.filter(item => item.localId !== localId);
      this.update({ queue: remaining, index: Math.max(0, Math.min(state.index, remaining.length - 1)) });
    },
  };
}
