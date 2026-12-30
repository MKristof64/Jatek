import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../cloudflare/feedback-worker/src/index.js';
import { boldCards } from '../cloudflare/feedback-worker/src/bold-cards.js';
import { hardcoreCards as workerHardcoreCards } from '../cloudflare/feedback-worker/src/hardcore-cards.js';
import { boldSpicyCards } from '../src/data/boldSpicyCards.js';
import { hardcoreCards } from '../src/data/hardcoreCards.js';
import { normalizeCatalog } from '../src/lib/feedback.js';

const addedCards = [
  ['bold-pikans-v2-never-279', 'bold'],
  ['bold-pikans-v2-never-280', 'bold'],
  ['bold-pikans-v2-never-281', 'bold'],
  ['bold-pikans-v2-never-282', 'bold'],
  ['bold-pikans-v2-never-283', 'bold'],
  ['bold-pikans-v2-never-284', 'bold'],
  ['bold-pikans-v2-never-285', 'bold'],
  ['bold-pikans-v2-never-286', 'bold'],
  ['bold-pikans-v2-never-287', 'bold'],
  ['bold-pikans-v2-never-288', 'bold'],
  ['bold-pikans-v2-never-289', 'bold'],
  ['bold-pikans-v2-never-290', 'bold'],
  ['bold-pikans-v2-never-291', 'bold'],
  ['bold-pikans-v2-never-292', 'bold'],
  ['bold-pikans-v2-never-293', 'bold'],
  ['bold-pikans-v2-never-294', 'bold'],
  ['bold-pikans-v2-never-295', 'bold'],
  ['bold-pikans-v2-never-296', 'bold'],
  ['bold-pikans-v2-never-297', 'bold'],
  ['bold-pikans-v2-never-298', 'bold'],
  ['bold-pikans-v2-never-299', 'bold'],
  ['bold-pikans-v2-never-300', 'bold'],
  ['hardcore-v1-never-115', 'hardcore'],
  ['hardcore-v1-never-116', 'hardcore'],
  ['hardcore-v1-never-117', 'hardcore'],
  ['hardcore-v1-never-118', 'hardcore'],
  ['hardcore-v1-never-119', 'hardcore'],
  ['hardcore-v1-never-120', 'hardcore'],
  ['hardcore-v1-never-121', 'hardcore'],
  ['hardcore-v1-never-122', 'hardcore'],
  ['hardcore-v1-never-123', 'hardcore'],
  ['hardcore-v1-never-124', 'hardcore'],
  ['hardcore-v1-never-125', 'hardcore'],
  ['hardcore-v1-never-126', 'hardcore'],
  ['hardcore-v1-never-127', 'hardcore'],
  ['hardcore-v1-never-128', 'hardcore'],
  ['hardcore-v1-never-129', 'hardcore'],
  ['hardcore-v1-never-130', 'hardcore'],
  ['hardcore-v1-never-131', 'hardcore'],
  ['hardcore-v1-never-132', 'hardcore'],
];

test('Capacitor can read the card catalog, but gets no admin CORS access', async () => {
  const origin = 'https://localhost';
  const get = (path, method = 'GET', requestedMethod = 'GET') => worker.fetch(
    new Request('https://example.test' + path, {
      method,
      headers: { Origin: origin, 'Access-Control-Request-Method': requestedMethod },
    }),
    { DB: { prepare: () => ({ all: async () => ({ results: [] }) }) } },
  );
  const response = await get('/api/cards?mode=all');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  const { cards } = await response.json();
  assert.equal(normalizeCatalog(cards).length, cards.length);
  for (const [id] of addedCards) {
    assert.equal(cards.filter((card) => card.id === id).length, 1);
  }
  assert.equal((await get('/api/cards', 'OPTIONS')).status, 204);
  assert.equal((await get('/api/cards', 'OPTIONS', 'POST')).status, 403);
  assert.equal((await get('/api/stats', 'OPTIONS')).status, 403);
});

test('only a complete, valid catalog can replace the offline decks', () => {
  const pair = [boldCards[0], workerHardcoreCards[0]];
  const valid = normalizeCatalog(pair);
  assert.equal(valid.length, 2);
  assert.deepEqual(normalizeCatalog(JSON.parse(JSON.stringify(valid))), valid);
  for (const bad of [null, {}, [], [pair[0]], [...pair, pair[0]], [...pair, null],
    [...pair, { ...pair[0], id: 'bad', text: '' }]]) {
    assert.deepEqual(normalizeCatalog(bad), []);
  }
});

const normalizedCard = (card) => ({
  id: card.id,
  mode: card.mode,
  kind: card.kind,
  title: card.title,
  text: card.text,
  durationSeconds:
    Number.isFinite(Number(card.durationSeconds))
      ? Number(card.durationSeconds)
      : card.kind === 'never'
        ? 0
        : 30,
});

test('all built-in bold and hardcore cards match the controller sources', () => {
  const gameCards = [...boldSpicyCards, ...hardcoreCards]
    .map(normalizedCard)
    .sort((firstCard, secondCard) => firstCard.id.localeCompare(secondCard.id));
  const controllerCards = [...boldCards, ...workerHardcoreCards]
    .map(normalizedCard)
    .sort((firstCard, secondCard) => firstCard.id.localeCompare(secondCard.id));

  assert.deepEqual(controllerCards, gameCards);
});

test('the new bold and hardcore cards are identical in the game and controller sources', () => {
  const gameCards = new Map([...boldSpicyCards, ...hardcoreCards].map((card) => [card.id, card]));
  const controllerCards = new Map(
    [...boldCards, ...workerHardcoreCards].map((card) => [card.id, card]),
  );

  assert.equal(addedCards.length, 40);

  addedCards.forEach(([id, mode]) => {
    const gameCard = gameCards.get(id);
    const controllerCard = controllerCards.get(id);

    assert.ok(gameCard, `Missing game card ${id}`);
    assert.ok(controllerCard, `Missing controller card ${id}`);
    assert.equal(gameCard.mode, mode);
    assert.equal(gameCard.kind, 'never');
    assert.equal(gameCard.title, 'Én még sosem...');
    assert.equal(controllerCard.mode, gameCard.mode);
    assert.equal(controllerCard.kind, gameCard.kind);
    assert.equal(controllerCard.title, gameCard.title);
    assert.equal(controllerCard.text, gameCard.text);
    assert.equal(controllerCard.durationSeconds, 0);
  });
});
