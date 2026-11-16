export function positionIndex(state) {
  return { confirmed: new Set((state.approvals || []).map(p => p.code)), recognized: new Set(state.recognizedCodes || []) };
}
export function lotStatus(code, index) {
  return index.confirmed.has(code) ? 'confirmed' : index.recognized.has(code) ? 'unresolved' : 'missing';
}
export function filterLots(state, { query = '', status = 'all' } = {}) {
  const index = positionIndex(state), text = query.trim().toUpperCase();
  return state.pending.filter(p =>
    (p.code.toUpperCase().includes(text) || (p.subdivision || '').toUpperCase().includes(text)) &&
    (status === 'all' || lotStatus(p.code, index) === status));
}
export function randomLots(lots, count, random = Math.random) {
  const shuffled = [...new Map(lots.map(p => [p.code, p])).values()];
  const size = Math.min(shuffled.length, Math.max(0, Math.floor(count)));
  for (let i = 0; i < size; i++) {
    const j = i + Math.floor(random() * (shuffled.length - i));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, size);
}
