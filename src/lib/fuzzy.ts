export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] === q[qi]) {
      streak += 1;
      score += 4 + streak * 2 + (i === 0 || /[^a-z0-9]/.test(t[i - 1]) ? 6 : 0);
      qi += 1;
    } else {
      streak = 0;
    }
  }
  if (qi < q.length) return 0;
  if (t === q) score += 40;
  else if (t.startsWith(q)) score += 24;
  else if (t.includes(q)) score += 12;
  return score - Math.max(0, t.length - q.length) * 0.01;
}

export function fuzzyFilter<T>(
  items: T[],
  query: string,
  text: (item: T) => string,
  limit = 50,
): T[] {
  if (!query.trim()) return items.slice(0, limit);
  return items
    .map((item) => ({ item, score: fuzzyScore(query, text(item)) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}