import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MAX_SAVED_GAMES,
  SAVED_GAMES_STORAGE_KEY,
  createSavedGameSnapshot,
  deleteSavedGame,
  loadSavedGames,
  storeSavedGames,
  upsertSavedGame,
} from '../src/lib/savedGames.js';

const readProjectFile = (relativePath) =>
  readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');

const players = [
  { id: 'player-1', name: 'Anna' },
  { id: 'player-2', name: 'Béla' },
];

const makeGame = ({
  cardId = 'card-1',
  cardText = 'voltam már itt',
  usedIds = [cardId],
  orderPosition = 0,
  playerIndex = 0,
  timer = null,
} = {}) => ({
  playerOrder: [0, 1],
  orderPosition,
  playerIndex,
  targetIndex: playerIndex === 0 ? 1 : 0,
  participantIndexes: [playerIndex],
  card: {
    id: cardId,
    mode: 'bold',
    kind: 'never',
    title: 'Én még sosem...',
    text: cardText,
    durationSeconds: timer?.durationSeconds ?? 0,
    safe: true,
  },
  usedIds,
  timer: timer ?? {
    cardId,
    durationSeconds: 0,
    remainingSeconds: 0,
    running: false,
    updatedAt: 0,
  },
});

const snapshotOptions = {
  id: 'saved-game-test',
  players,
  modeId: 'bold',
  cardOptions: {
    includeDuelCards: true,
    includeRoundtableCards: false,
  },
};

test('a saved game keeps players, deck progress and a rendered card history', () => {
  const first = createSavedGameSnapshot({
    ...snapshotOptions,
    game: makeGame(),
    renderedCardText: 'Anna volt már itt',
    now: 1_000,
  });
  const second = createSavedGameSnapshot({
    ...snapshotOptions,
    game: makeGame({
      cardId: 'card-2',
      cardText: 'küldtem már üzenetet',
      usedIds: ['card-1', 'card-2'],
      orderPosition: 1,
      playerIndex: 1,
    }),
    renderedCardText: 'Béla küldött már üzenetet',
    previous: first,
    now: 2_000,
  });

  assert.deepEqual(second.players, players);
  assert.equal(second.modeId, 'bold');
  assert.equal(second.game.card.id, 'card-2');
  assert.deepEqual(second.game.usedIds, ['card-1', 'card-2']);
  assert.deepEqual(
    second.playedCards.map((card) => card.text),
    ['Anna volt már itt', 'Béla küldött már üzenetet'],
  );
  assert.equal(second.cardOptions.includeRoundtableCards, false);
});

test('timer-only saves do not duplicate the current card and pause elapsed time', () => {
  const first = createSavedGameSnapshot({
    ...snapshotOptions,
    game: makeGame({
      timer: {
        cardId: 'card-1',
        durationSeconds: 30,
        remainingSeconds: 30,
        running: true,
        updatedAt: 1_000,
      },
    }),
    renderedCardText: 'Anna volt már itt',
    now: 6_000,
  });
  const timerUpdate = createSavedGameSnapshot({
    ...snapshotOptions,
    game: first.game,
    renderedCardText: 'Anna volt már itt',
    previous: first,
    now: 7_000,
  });

  assert.equal(first.game.timer.remainingSeconds, 25);
  assert.equal(first.game.timer.running, false);
  assert.equal(timerUpdate.playedCards.length, 1);
});

test('controller-length cards and five-minute timers survive saving and resuming', () => {
  const cardId = 'controller-card-' + 'x'.repeat(104);
  const cardText = 'a'.repeat(420);
  const snapshot = createSavedGameSnapshot({
    ...snapshotOptions,
    game: makeGame({
      cardId,
      cardText,
      timer: { cardId, durationSeconds: 300, remainingSeconds: 300, running: true, updatedAt: 1_000 },
    }),
    renderedCardText: cardText,
    now: 11_000,
  });
  const resumed = loadSavedGames({ getItem: () => JSON.stringify([snapshot]) })[0];
  assert.equal(resumed.game.card.text, cardText);
  assert.equal(resumed.playedCards[0].text, cardText);
  assert.equal(resumed.game.card.id, cardId);
  assert.deepEqual(resumed.game.usedIds, [cardId]);
  assert.equal(resumed.game.timer.durationSeconds, 300);
  assert.equal(resumed.game.timer.remainingSeconds, 290);
});

test('full storage reports a failed save without throwing away in-memory progress', () => {
  const snapshot = createSavedGameSnapshot({ ...snapshotOptions, game: makeGame(), now: 1_000 });
  const result = storeSavedGames([snapshot], { setItem() { throw new Error('QuotaExceededError'); } });
  assert.equal(result.ok, false);
  assert.equal(result.games[0].game.card.id, 'card-1');
});

test('a blocked storage getter keeps the in-memory game available', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('Storage blocked', 'SecurityError'); },
    });
    const snapshot = createSavedGameSnapshot({ ...snapshotOptions, game: makeGame(), now: 1_000 });
    assert.deepEqual(loadSavedGames(), []);
    const result = storeSavedGames([snapshot]);
    assert.equal(result.ok, false);
    assert.equal(result.games[0].id, snapshot.id);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('saved games take priority over a replaceable catalog at the storage limit', () => {
  const values = new Map([['catalog', 'offline cards'], ['players', 'unchanged']]);
  const storage = {
    getItem: (key) => values.get(key),
    removeItem: (key) => values.delete(key),
    setItem(key, value) {
      if (values.has('catalog')) throw new DOMException('Full', 'QuotaExceededError');
      values.set(key, value);
    },
  };
  const snapshot = createSavedGameSnapshot({ ...snapshotOptions, game: makeGame(), now: 1_000 });
  assert.equal(storeSavedGames([snapshot], storage, 'catalog').ok, true);
  assert.equal(values.get('players'), 'unchanged');
  assert.equal(values.has('catalog'), false);
  assert.equal(loadSavedGames(storage)[0].id, snapshot.id);
});

test('storage round-trip rejects corrupt entries and delete removes only the chosen save', () => {
  const values = new Map();
  const storage = {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
  const snapshot = createSavedGameSnapshot({
    ...snapshotOptions,
    game: makeGame(),
    renderedCardText: 'Anna volt már itt',
    now: 1_000,
  });

  const result = storeSavedGames([snapshot, { broken: true }], storage);
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(values.get(SAVED_GAMES_STORAGE_KEY)).length, 1);
  assert.equal(loadSavedGames(storage)[0].id, snapshot.id);
  assert.deepEqual(deleteSavedGame(loadSavedGames(storage), snapshot.id), []);
});

test('upsert keeps the newest bounded set of saves', () => {
  let savedGames = [];

  for (let index = 0; index < MAX_SAVED_GAMES + 3; index += 1) {
    const snapshot = createSavedGameSnapshot({
      ...snapshotOptions,
      id: `saved-game-${index}`,
      game: makeGame({ cardId: `card-${index + 1}` }),
      renderedCardText: `Kártya ${index + 1}`,
      now: index + 1,
    });
    savedGames = upsertSavedGame(savedGames, snapshot);
  }

  assert.equal(savedGames.length, MAX_SAVED_GAMES);
  assert.equal(savedGames[0].id, `saved-game-${MAX_SAVED_GAMES + 2}`);
  assert.equal(savedGames.at(-1).id, 'saved-game-3');
});

test('settings and home wire game saving without the removed intro sentence', async () => {
  const [appSource, homeSource, settingsSource] = await Promise.all([
    readProjectFile('src/App.jsx'),
    readProjectFile('src/pages/HomePage.jsx'),
    readProjectFile('src/pages/SettingsPage.jsx'),
  ]);

  assert.match(appSource, /savedGames: SAVED_GAMES_STORAGE_KEY/);
  assert.match(appSource, /createSavedGameSnapshot/);
  assert.match(appSource, /<SavedGamesPage/);
  assert.match(homeSource, /Korábbi játékok/);
  assert.match(settingsSource, /label="Játék mentése"/);
  assert.doesNotMatch(settingsSource, /label="Hang"/);
  assert.doesNotMatch(
    homeSource,
    /Gyors körök, céljátékosok és többféle hangulat egy telefonra szabott kártyás felületen/,
  );
});
