import { CARD_TEXT_LIMIT, CARD_ID_LIMIT, CARD_DURATION_LIMIT } from '../data/cardLimits.js';

const defaultFeedbackApiUrl = 'https://jatek.kristof-madarasz159.workers.dev';

const feedbackConfig = {
  apiUrl: String(import.meta.env?.VITE_FEEDBACK_API_URL ?? defaultFeedbackApiUrl).replace(/\/+$/, ''),
};

function isValidFeedbackUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

export function isFeedbackConfigured() {
  return isValidFeedbackUrl(feedbackConfig.apiUrl);
}

function safeText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function normalizeRemoteCard(row) {
  const kind = ['never', 'duel', 'roundtable'].includes(row?.kind) ? row.kind : 'never';
  const durationSeconds = Number(row?.durationSeconds ?? row?.duration_seconds);

  return {
    id: safeText(row?.id, CARD_ID_LIMIT),
    mode: safeText(row?.mode, 40),
    kind,
    title: safeText(row?.title, 80) || 'Én még sosem...',
    text: safeText(row?.text, CARD_TEXT_LIMIT),
    durationSeconds: Number.isFinite(durationSeconds)
      ? Math.max(0, Math.min(CARD_DURATION_LIMIT, Math.floor(durationSeconds)))
      : kind === 'never'
        ? 0
        : 30,
    category: safeText(row?.category, 80),
    sortOrder: Number(row?.sortOrder ?? row?.sort_order) || 0,
    safe: row?.safe !== false,
    source: safeText(row?.source, 40) || 'remote',
  };
}

// A mode=all snapshot replaces both decks. Never overwrite a good cache with a partial response.
export function normalizeCatalog(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const ids = new Set();
  const modes = new Set();
  const cards = [];
  for (const row of rows) {
    if (typeof row?.id !== 'string' || typeof row.text !== 'string' ||
        !['classic', 'bold', 'hardcore', 'university'].includes(row.mode) ||
        !['never', 'duel', 'roundtable'].includes(row.kind)) return [];
    const card = normalizeRemoteCard(row);
    if (!card.id || !card.text || ids.has(card.id)) return [];
    ids.add(card.id);
    modes.add(card.mode);
    cards.push(card);
  }
  return modes.has('bold') && modes.has('hardcore') ? cards : [];
}

export async function fetchRemoteCards() {
  if (!isFeedbackConfigured()) {
    return { ok: false, reason: 'not-configured', cards: [] };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(`${feedbackConfig.apiUrl}/api/cards?mode=all&_=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, reason: 'cloudflare-error', status: response.status, cards: [] };
    }

    const data = await response.json();
    const cards = normalizeCatalog(data?.cards);
    if (!cards.length) return { ok: false, reason: 'invalid-catalog', cards: [] };

    return { ok: true, cards, updatedAt: data?.updatedAt ?? data?.updated_at ?? null };
  } catch (error) {
    return {
      ok: false,
      reason: error?.name === 'AbortError' ? 'timeout' : 'network-error',
      cards: [],
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
