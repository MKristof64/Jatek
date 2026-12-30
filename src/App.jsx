import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Settings } from 'lucide-react';
import { Peer } from 'peerjs';
import AppIntro from './components/AppIntro.jsx';
import ConfirmDialog from './components/ConfirmDialog.jsx';
import LandscapeRatioPicker from './components/LandscapeRatioPicker.jsx';
import {
  clearFullscreenViewport,
  enterAppFullscreen,
  getFullscreenElement,
  getFallbackFullscreen,
  lockGameFullscreen,
  lockLandscapeOrientation,
  lockPortraitOrientation,
  refreshFullscreenViewport,
  unlockGameFullscreen,
} from './lib/fullscreen.js';
import Layout from './components/Layout.jsx';
import { cards } from './data/cards.js';
import { CARD_TEXT_LIMIT, CARD_ID_LIMIT, CARD_DURATION_LIMIT } from './data/cardLimits.js';
import {
  normalizeLandscapeRatio,
  toggleLandscapeRatio,
} from './data/displayRatios.js';
import { getModeById } from './data/modes.js';
import { fetchRemoteCards, normalizeCatalog } from './lib/feedback.js';
import {
  SAVED_GAMES_STORAGE_KEY,
  createSavedGameId,
  createSavedGameSnapshot,
  deleteSavedGame,
  loadSavedGames,
  storeSavedGames,
  upsertSavedGame,
} from './lib/savedGames.js';
import useNativeAppUpdater from './lib/useNativeAppUpdater.js';
import {
  createRoomCode,
  getCardSourceModes,
  getParticipantIndexes,
  pickRandomCard,
  pickTargetIndex,
  shufflePlayerIndexes,
} from './lib/gameEngine.js';
import GamePage from './pages/GamePage.jsx';
import GameSelectPage from './pages/GameSelectPage.jsx';
import GameLoadBoundary from './components/GameLoadBoundary.jsx';
import { gameLocation, initialGameFromSearch } from './lib/gameNavigation.js';
import HomePage from './pages/HomePage.jsx';
import ModeSelectPage from './pages/ModeSelectPage.jsx';
import PlayersPage from './pages/PlayersPage.jsx';
import RoomPage from './pages/RoomPage.jsx';
import SavedGamesPage from './pages/SavedGamesPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';

const DarkroomPage = lazy(() => import('./darkroom/DarkroomPage.jsx'));

const storageKeys = {
  players: 'enmegsosem.players',
  settings: 'enmegsosem.settings',
  selectedMode: 'enmegsosem.selectedMode',
  game: 'enmegsosem.game',
  room: 'enmegsosem.room',
  currentRoomPlayerId: 'enmegsosem.currentRoomPlayerId',
  savedGames: SAVED_GAMES_STORAGE_KEY,
  catalog: 'enmegsosem.catalog.v1',
};

const legacyStorageKeys = {
  customCards: 'enmegsosem.customCards',
};

const roomRoles = {
  host: 'host',
  narrator: 'narrator',
  player: 'player',
};

const onlineMessageTypes = {
  joinRoom: 'join-room',
  joinAccepted: 'join-accepted',
  joinRejected: 'join-rejected',
  state: 'state',
  control: 'control',
  leave: 'leave',
  removed: 'removed',
  roomEnded: 'room-ended',
};

const defaultOnlineStatus = {
  mode: 'offline',
  state: 'idle',
  message: 'Offline',
};

const defaultSettings = {
  darkMode: true,
  saveGames: false,
  includeDuelCards: true,
  includeRoundtableCards: true,
  landscapeRatio: null,
};

const limits = {
  players: 24,
  roomParticipants: 15,
  playerNameLength: 24,
};

const initialTimer = {
  cardId: null,
  durationSeconds: 0,
  remainingSeconds: 0,
  running: false,
  updatedAt: 0,
};

const initialGame = {
  playerOrder: [],
  orderPosition: 0,
  playerIndex: 0,
  targetIndex: 1,
  participantIndexes: [],
  card: null,
  usedIds: [],
  timer: initialTimer,
};

const pages = {
  home: 'home',
  players: 'players',
  room: 'room',
  modes: 'modes',
  game: 'game',
  settings: 'settings',
  gameSelect: 'game-select',
  darkroom: 'darkroom',
  savedGames: 'saved-games',
};

const androidDownloadUrl =
  'https://github.com/MKristof64/Jatek/releases/latest/download/Az-ivos-jatek.apk';
const isNativeAppBuild = import.meta.env.MODE.startsWith('android');
const isDevPagesBuild = import.meta.env.MODE === 'devpages';
const isDevMotionBuild = isDevPagesBuild || import.meta.env.MODE === 'android-dev';

function shouldRequestNativeGameFullscreen() {
  return !Capacitor.isNativePlatform();
}

function shouldRequestNativePageFullscreen(page) {
  return Capacitor.isNativePlatform() || page === pages.game;
}

function lockSelectedOrientation(landscapeRatio) {
  return landscapeRatio
    ? lockLandscapeOrientation()
    : lockPortraitOrientation();
}

function syncAppChromeColor(darkMode = true) {
  const color = darkMode ? '#5f0029' : '#fff0f4';
  document
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((meta) => meta.setAttribute('content', color));
  document.documentElement.dataset.appTheme = darkMode ? 'dark' : 'light';
  document.documentElement.style.backgroundColor = color;
  document.body.style.backgroundColor = color;
}

function loadJson(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    const serialized = JSON.stringify(value);
    if (localStorage.getItem(key) !== serialized) {
      localStorage.setItem(key, serialized);
    }
    return true;
  } catch {
    // Storage can be disabled or full; the in-memory game state should still work.
    return false;
  }
}

function removeStoredKey(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage failures so clearing data never crashes the UI.
  }
}

function removeSessionKey(key) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

function sanitizeText(value, maxLength) {
  if (typeof value !== 'string') return '';

  return value
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeId(value, fallbackPrefix, maxLength = 80) {
  if (typeof value !== 'string') return createId(fallbackPrefix);
  const safeId = value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, maxLength);
  return safeId || createId(fallbackPrefix);
}

function sanitizePlayers(value, limit = limits.players) {
  if (!Array.isArray(value)) return [];

  return value
    .slice(0, limit)
    .map((player) => ({
      id: sanitizeId(player?.id, 'player'),
      name: sanitizeText(player?.name, limits.playerNameLength),
    }))
    .filter((player) => player.name.length > 0);
}

function loadPlayers() {
  return sanitizePlayers(loadJson(storageKeys.players, []));
}

function loadSettings() {
  const savedSettings = loadJson(storageKeys.settings, {});
  if (!savedSettings || typeof savedSettings !== 'object' || Array.isArray(savedSettings)) {
    return defaultSettings;
  }

  return {
    darkMode:
      typeof savedSettings.darkMode === 'boolean'
        ? savedSettings.darkMode
        : defaultSettings.darkMode,
    saveGames:
      typeof savedSettings.saveGames === 'boolean'
        ? savedSettings.saveGames
        : defaultSettings.saveGames,
    includeDuelCards:
      typeof savedSettings.includeDuelCards === 'boolean'
        ? savedSettings.includeDuelCards
        : defaultSettings.includeDuelCards,
    includeRoundtableCards:
      typeof savedSettings.includeRoundtableCards === 'boolean'
        ? savedSettings.includeRoundtableCards
        : defaultSettings.includeRoundtableCards,
    landscapeRatio: normalizeLandscapeRatio(savedSettings.landscapeRatio),
  };
}

function sanitizeRoom(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const code = String(value.code ?? '').replace(/\D/g, '').slice(0, 6);
  const hostPlayerId = sanitizeId(value.hostPlayerId, 'player');
  const savedRoles =
    value.rolesByPlayerId && typeof value.rolesByPlayerId === 'object'
      ? value.rolesByPlayerId
      : {};
  const rolesByPlayerId = Object.entries(savedRoles).reduce((roles, [playerId, role]) => {
    const safeRole = Object.values(roomRoles).includes(role) ? role : roomRoles.player;
    roles[sanitizeId(playerId, 'player')] = safeRole;
    return roles;
  }, {});

  if (code.length !== 6) return null;

  return {
    code,
    peerId: createRoomPeerId(code),
    hostPlayerId,
    rolesByPlayerId: {
      ...rolesByPlayerId,
      [hostPlayerId]: roomRoles.host,
    },
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
  };
}

function loadSelectedMode() {
  const savedMode = loadJson(storageKeys.selectedMode, 'classic');
  return getModeById(typeof savedMode === 'string' ? savedMode : 'classic').id;
}

function sanitizeCard(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const safeKind = ['never', 'duel', 'roundtable'].includes(value.kind) ? value.kind : 'never';
  const durationSeconds = Number.isFinite(value.durationSeconds)
    ? Math.max(0, Math.min(CARD_DURATION_LIMIT, Math.floor(value.durationSeconds)))
    : 0;

  return {
    id: sanitizeId(value.id, 'card', CARD_ID_LIMIT),
    mode: getModeById(value.mode).id,
    kind: safeKind,
    title: sanitizeText(value.title, 80) || 'Én még sosem...',
    text: sanitizeText(value.text, CARD_TEXT_LIMIT),
    durationSeconds,
    safe: value.safe !== false,
  };
}

function getCardDurationSeconds(card) {
  return Number.isFinite(card?.durationSeconds)
    ? Math.max(0, Math.min(CARD_DURATION_LIMIT, Math.floor(card.durationSeconds)))
    : 0;
}

function createTimerState(card, now = Date.now()) {
  const durationSeconds = getCardDurationSeconds(card);

  return {
    cardId: card?.id ?? null,
    durationSeconds,
    remainingSeconds: durationSeconds,
    running: false,
    updatedAt: now,
  };
}

function getTimerRemainingSeconds(timer, now = Date.now()) {
  if (!timer || typeof timer !== 'object' || Array.isArray(timer)) return 0;

  const durationSeconds = Number.isFinite(timer.durationSeconds)
    ? Math.max(0, Math.min(CARD_DURATION_LIMIT, Math.floor(timer.durationSeconds)))
    : 0;
  const remainingSeconds = Number.isFinite(timer.remainingSeconds)
    ? Math.max(0, Math.min(durationSeconds, Math.ceil(timer.remainingSeconds)))
    : 0;

  if (!timer.running) return remainingSeconds;

  const updatedAt = Number.isFinite(timer.updatedAt) ? timer.updatedAt : now;
  const elapsedSeconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  return Math.max(0, remainingSeconds - elapsedSeconds);
}

function sanitizeTimer(value, card = null) {
  const fallback = createTimerState(card);

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fallback;
  }

  const cardId = typeof value.cardId === 'string' ? sanitizeId(value.cardId, 'card', CARD_ID_LIMIT) : fallback.cardId;
  if (card?.id && cardId !== card.id) {
    return fallback;
  }

  const durationSeconds = Number.isFinite(value.durationSeconds)
    ? Math.max(0, Math.min(CARD_DURATION_LIMIT, Math.floor(value.durationSeconds)))
    : fallback.durationSeconds;
  const remainingSeconds = Number.isFinite(value.remainingSeconds)
    ? Math.max(0, Math.min(durationSeconds, Math.ceil(value.remainingSeconds)))
    : fallback.remainingSeconds;

  return {
    cardId,
    durationSeconds,
    remainingSeconds,
    running: Boolean(value.running && durationSeconds > 0 && remainingSeconds > 0),
    updatedAt: Number.isFinite(value.updatedAt) ? Math.max(0, value.updatedAt) : fallback.updatedAt,
  };
}

function sanitizeGame(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return initialGame;
  }

  const playerOrder = Array.isArray(value.playerOrder)
    ? value.playerOrder.filter(Number.isInteger)
    : [];
  const participantIndexes = Array.isArray(value.participantIndexes)
    ? value.participantIndexes.filter(Number.isInteger)
    : [];
  const usedIds = Array.isArray(value.usedIds)
    ? value.usedIds.filter((id) => typeof id === 'string').slice(0, 2000)
    : [];
  const card = sanitizeCard(value.card);

  return {
    playerOrder,
    orderPosition: Number.isInteger(value.orderPosition) ? value.orderPosition : 0,
    playerIndex: Number.isInteger(value.playerIndex) ? value.playerIndex : 0,
    targetIndex: Number.isInteger(value.targetIndex) ? value.targetIndex : 1,
    participantIndexes,
    card,
    usedIds,
    timer: sanitizeTimer(value.timer, card),
  };
}

function getLiveGameState(value, now = Date.now()) {
  const safeGame = sanitizeGame(value);
  const timer = sanitizeTimer(safeGame.timer, safeGame.card);
  if (!timer.running) return safeGame;

  const remainingSeconds = getTimerRemainingSeconds(timer, now);
  return {
    ...safeGame,
    timer: {
      ...timer,
      remainingSeconds,
      running: remainingSeconds > 0,
      updatedAt: now,
    },
  };
}

function toggleTimerState(value, now = Date.now()) {
  const safeGame = sanitizeGame(value);
  const timer = sanitizeTimer(safeGame.timer, safeGame.card);
  if (!timer.cardId || timer.durationSeconds <= 0) return safeGame;

  const remainingSeconds = getTimerRemainingSeconds(timer, now);
  const shouldPause = timer.running && remainingSeconds > 0;
  const nextRemainingSeconds = shouldPause
    ? remainingSeconds
    : remainingSeconds > 0
      ? remainingSeconds
      : timer.durationSeconds;

  return {
    ...safeGame,
    timer: {
      ...timer,
      remainingSeconds: nextRemainingSeconds,
      running: !shouldPause,
      updatedAt: now,
    },
  };
}

function clearStoredRoomState() {
  removeStoredKey(storageKeys.room);
  removeStoredKey(storageKeys.game);
  removeStoredKey(storageKeys.currentRoomPlayerId);
  removeSessionKey(storageKeys.currentRoomPlayerId);

  try {
    Object.keys(sessionStorage)
      .filter((key) => key.startsWith(`${storageKeys.currentRoomPlayerId}.`))
      .forEach(removeSessionKey);
  } catch {
    // Session storage may be blocked; the in-memory room still works.
  }
}

function removeRoomRole(room, playerId) {
  if (!room) return room;
  const nextRoles = { ...room.rolesByPlayerId };
  delete nextRoles[playerId];
  return {
    ...room,
    rolesByPlayerId: nextRoles,
  };
}

function createId(prefix) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function createRoomPeerId(code) {
  return `enmegsosem-${String(code ?? '').replace(/\D/g, '').slice(0, 6)}`;
}

function sanitizeRoomCode(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 6);
}

function sendPeerMessage(connection, message) {
  try {
    if (connection?.open) {
      connection.send(message);
      return true;
    }
  } catch {
    // Dead connections are removed lazily by close/error handlers.
  }

  return false;
}

function mergeLocalAndRemoteCards(localCards, remoteCards, modeId) {
  const sourceModes = getCardSourceModes(modeId);
  const remoteModeCards = remoteCards.filter((card) => sourceModes.includes(card.mode));
  if (['bold', 'hardcore', 'university'].includes(modeId) && remoteModeCards.length > 0) {
    return remoteModeCards;
  }

  const cardsById = new Map(localCards.map((card) => [card.id, card]));
  remoteModeCards.forEach((card) => {
    cardsById.set(card.id, card);
  });

  return [...cardsById.values()].sort((firstCard, secondCard) => {
    const firstOrder = Number(firstCard.sortOrder) || 0;
    const secondOrder = Number(secondCard.sortOrder) || 0;
    return firstOrder - secondOrder;
  });
}

function playFeedback() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, context.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.12);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.addEventListener('ended', () => void context.close(), { once: true });
    oscillator.start();
    oscillator.stop(context.currentTime + 0.13);
  } catch {
    // Browser audio can be blocked until user interaction; the game still works.
  }
}

export default function App() {
  const [page, setPage] = useState(() => initialGameFromSearch(window.location.search) === 'darkroom' ? pages.darkroom : pages.home);
  const [players, setPlayers] = useState(loadPlayers);
  const [settings, setSettings] = useState(loadSettings);
  const [selectedMode, setSelectedMode] = useState(loadSelectedMode);
  const [game, setGame] = useState(initialGame);
  const [savedGames, setSavedGames] = useState(loadSavedGames);
  const [saveFailed, setSaveFailed] = useState(false);
  const [activeSavedGameId, setActiveSavedGameId] = useState(null);
  const [remoteCards, setRemoteCards] = useState(() =>
    normalizeCatalog(loadJson(storageKeys.catalog, [])),
  );
  const catalogRequest = useRef(null);
  const [room, setRoom] = useState(null);
  const [currentRoomPlayerId, setCurrentRoomPlayerId] = useState(null);
  const [onlineStatus, setOnlineStatus] = useState(defaultOnlineStatus);
  const [pendingConfirmation, setPendingConfirmation] = useState(null);
  const [savedGamePendingDeleteId, setSavedGamePendingDeleteId] = useState(null);
  const [gameExitSettingsOpen, setGameExitSettingsOpen] = useState(false);
  const [introState, setIntroState] = useState(isDevMotionBuild ? 'visible' : null);
  const { appUpdate, installUpdate } = useNativeAppUpdater();
  const peerRef = useRef(null);
  const peerModeRef = useRef('offline');
  const hostConnectionsRef = useRef(new Map());
  const guestConnectionRef = useRef(null);
  const latestStateRef = useRef(null);
  const advanceGameRef = useRef(null);
  const toggleTimerRef = useRef(null);
  const localPlayersRef = useRef(players);
  const savedGamesRef = useRef(savedGames);
  const activeSavedGameIdRef = useRef(activeSavedGameId);
  const persistCurrentGameRef = useRef(null);
  const gameHistoryGuardRef = useRef(false);
  const gameWasBackgroundedRef = useRef(false);
  const darkroomRef = useRef(null);

  const chooseGame = (gameId) => {
    window.history.replaceState(window.history.state, '', gameLocation(window.location.href, gameId));
    setPage(gameId === 'darkroom' ? pages.darkroom : gameId === 'drinking' ? pages.home : pages.gameSelect);
  };

  useEffect(() => {
    if (page !== pages.darkroom || Capacitor.isNativePlatform()) return undefined;
    window.history.pushState({ darkroomGuard: true }, '', window.location.href);
    const handleBack = () => {
      window.history.pushState({ darkroomGuard: true }, '', window.location.href);
      if (!darkroomRef.current?.handleBack()) chooseGame('chooser');
    };
    window.addEventListener('popstate', handleBack);
    return () => window.removeEventListener('popstate', handleBack);
  }, [page]);

  useEffect(() => {
    if (!isDevMotionBuild) return undefined;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const visibleDuration = reducedMotion ? 0 : 720;
    const exitDuration = reducedMotion ? 0 : 230;
    const exitTimer = window.setTimeout(() => setIntroState('leaving'), visibleDuration);
    const removeTimer = window.setTimeout(
      () => setIntroState(null),
      visibleDuration + exitDuration,
    );

    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(removeTimer);
    };
  }, []);

  useEffect(() => {
    const syncChrome = () => syncAppChromeColor(settings.darkMode);
    syncChrome();

    window.addEventListener('focus', syncChrome);
    window.addEventListener('pageshow', syncChrome);
    document.addEventListener('visibilitychange', syncChrome);

    return () => {
      window.removeEventListener('focus', syncChrome);
      window.removeEventListener('pageshow', syncChrome);
      document.removeEventListener('visibilitychange', syncChrome);
    };
  }, [settings.darkMode]);

  useEffect(() => {
    clearStoredRoomState();
    removeStoredKey(legacyStorageKeys.customCards);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;

    let retryTimer = 0;
    const enforcePreferredOrientation = () => {
      if (document.visibilityState === 'hidden') return;

      window.clearTimeout(retryTimer);
      void lockSelectedOrientation(page === pages.darkroom ? null : settings.landscapeRatio);
      retryTimer = window.setTimeout(
        () => void lockSelectedOrientation(page === pages.darkroom ? null : settings.landscapeRatio),
        250,
      );
    };

    enforcePreferredOrientation();
    window.addEventListener('focus', enforcePreferredOrientation);
    window.addEventListener('pageshow', enforcePreferredOrientation);
    window.addEventListener('orientationchange', enforcePreferredOrientation);
    window.addEventListener('pointerdown', enforcePreferredOrientation, {
      capture: true,
      once: true,
    });
    document.addEventListener('visibilitychange', enforcePreferredOrientation);
    window.screen?.orientation?.addEventListener?.('change', enforcePreferredOrientation);

    return () => {
      window.clearTimeout(retryTimer);
      window.removeEventListener('focus', enforcePreferredOrientation);
      window.removeEventListener('pageshow', enforcePreferredOrientation);
      window.removeEventListener('orientationchange', enforcePreferredOrientation);
      window.removeEventListener('pointerdown', enforcePreferredOrientation, true);
      document.removeEventListener('visibilitychange', enforcePreferredOrientation);
      window.screen?.orientation?.removeEventListener?.('change', enforcePreferredOrientation);
    };
  }, [page, settings.landscapeRatio]);

  useEffect(() => {
    let viewportFrame = 0;

    const syncAppViewport = () => {
      window.cancelAnimationFrame(viewportFrame);
      viewportFrame = window.requestAnimationFrame(refreshFullscreenViewport);
    };

    const syncAppViewportSoon = () => {
      syncAppViewport();
      window.setTimeout(refreshFullscreenViewport, 120);
      window.setTimeout(refreshFullscreenViewport, 420);
    };

    syncAppViewportSoon();
    window.addEventListener('focus', syncAppViewportSoon);
    window.addEventListener('pageshow', syncAppViewportSoon);
    window.addEventListener('resize', syncAppViewport);
    window.addEventListener('orientationchange', syncAppViewportSoon);
    window.visualViewport?.addEventListener('resize', syncAppViewport);
    window.visualViewport?.addEventListener('scroll', syncAppViewport);

    return () => {
      window.cancelAnimationFrame(viewportFrame);
      window.removeEventListener('focus', syncAppViewportSoon);
      window.removeEventListener('pageshow', syncAppViewportSoon);
      window.removeEventListener('resize', syncAppViewport);
      window.removeEventListener('orientationchange', syncAppViewportSoon);
      window.visualViewport?.removeEventListener('resize', syncAppViewport);
      window.visualViewport?.removeEventListener('scroll', syncAppViewport);
      clearFullscreenViewport();
    };
  }, []);

  useEffect(() => {
    if (room) return;
    localPlayersRef.current = players;
    saveJson(storageKeys.players, players);
  }, [players, room]);

  useEffect(() => {
    saveJson(storageKeys.settings, settings);
  }, [settings]);

  useEffect(() => {
    saveJson(storageKeys.selectedMode, selectedMode);
  }, [selectedMode]);

  useEffect(() => {
    savedGamesRef.current = savedGames;
  }, [savedGames]);

  useEffect(() => {
    activeSavedGameIdRef.current = activeSavedGameId;
  }, [activeSavedGameId]);

  const refreshCatalog = useCallback(() => {
    if (catalogRequest.current) return catalogRequest.current;
    const request = fetchRemoteCards().then((result) => {
      if (catalogRequest.current !== request) return { ok: false };
      catalogRequest.current = null;
      if (!result.ok) return result;
      const cached = saveJson(storageKeys.catalog, result.cards);
      setRemoteCards(result.cards);
      return { ok: true, cached };
    });
    catalogRequest.current = request;
    return request;
  }, []);

  useEffect(() => {
    const loadRemoteCards = () => {
      if (document.visibilityState !== 'hidden') void refreshCatalog();
    };

    loadRemoteCards();
    const intervalId = window.setInterval(loadRemoteCards, 300000);
    document.addEventListener('visibilitychange', loadRemoteCards);
    window.addEventListener('online', loadRemoteCards);
    return () => {
      catalogRequest.current = null;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', loadRemoteCards);
      window.removeEventListener('online', loadRemoteCards);
    };
  }, [refreshCatalog]);

  useEffect(() => {
    latestStateRef.current = {
      room,
      players,
      selectedMode,
      game,
      currentRoomPlayerId,
    };
  }, [currentRoomPlayerId, game, players, room, selectedMode]);

  useEffect(() => {
    const syncFromStorage = (event) => {
      if ((event.key === null || event.key === storageKeys.players) && !latestStateRef.current?.room) {
        setPlayers(loadPlayers());
      }
      if (
        event.key === null ||
        event.key === storageKeys.room ||
        event.key === storageKeys.game ||
        event.key === storageKeys.currentRoomPlayerId
      ) {
        clearStoredRoomState();
      }
      if (event.key === null || event.key === storageKeys.selectedMode) {
        setSelectedMode(loadSelectedMode());
      }
      if (event.key === null || event.key === storageKeys.savedGames) {
        const nextSavedGames = loadSavedGames();
        savedGamesRef.current = nextSavedGames;
        setSavedGames(nextSavedGames);
      }
    };

    window.addEventListener('storage', syncFromStorage);
    return () => window.removeEventListener('storage', syncFromStorage);
  }, []);

  useEffect(() => {
    if (room && game.card && currentRoomPlayerId && [pages.home, pages.players, pages.room, pages.modes].includes(page)) {
      setPage(pages.game);
    }
  }, [currentRoomPlayerId, game.card, page, room]);

  useEffect(() => {
    if (room && !game.card && currentRoomPlayerId && page === pages.game) {
      setPage(pages.room);
    }
  }, [currentRoomPlayerId, game.card, page, room]);

  useEffect(() => {
    if (!room && currentRoomPlayerId) {
      setCurrentRoomPlayerId(null);
      setGame(initialGame);
      if (page === pages.game || page === pages.room) {
        setPage(pages.home);
      }
    }
  }, [currentRoomPlayerId, page, room]);

  useEffect(() => {
    const shouldLockPageFullscreen = shouldRequestNativePageFullscreen(page);

    if (!shouldLockPageFullscreen) {
      void unlockGameFullscreen();
      gameHistoryGuardRef.current = false;
      gameWasBackgroundedRef.current = false;
      return undefined;
    }

    let viewportFrame = 0;
    const persistGameFullscreen = page === pages.game;
    const requestNativeFullscreen =
      persistGameFullscreen && shouldRequestNativeGameFullscreen();

    const syncViewport = () => {
      window.cancelAnimationFrame(viewportFrame);
      viewportFrame = window.requestAnimationFrame(refreshFullscreenViewport);
    };

    const enterFullscreenForCurrentPage = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;

      syncAppChromeColor(settings.darkMode);
      refreshFullscreenViewport();

      if (persistGameFullscreen) {
        void lockGameFullscreen({ requestNative: requestNativeFullscreen }).then(() =>
          lockSelectedOrientation(settings.landscapeRatio),
        );
      } else {
        void enterAppFullscreen({ persistGame: false, requestNative: false });
      }

      window.setTimeout(refreshFullscreenViewport, 120);
      window.setTimeout(refreshFullscreenViewport, 420);
    };

    const requestFullscreenAfterGesture = (event) => {
      if (event?.type === 'keydown' && event.key === 'Escape') return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;

      refreshFullscreenViewport();
      if (requestNativeFullscreen && !getFullscreenElement()) {
        void lockGameFullscreen({ requestNative: true }).then(() =>
          lockSelectedOrientation(settings.landscapeRatio),
        );
      } else if (persistGameFullscreen) {
        void lockSelectedOrientation(settings.landscapeRatio);
      }
    };

    enterFullscreenForCurrentPage();
    window.addEventListener('focus', enterFullscreenForCurrentPage);
    window.addEventListener('pageshow', enterFullscreenForCurrentPage);
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', enterFullscreenForCurrentPage);
    if (requestNativeFullscreen) {
      window.addEventListener('pointerdown', requestFullscreenAfterGesture, true);
      window.addEventListener('touchstart', requestFullscreenAfterGesture, true);
      window.addEventListener('click', requestFullscreenAfterGesture, true);
      window.addEventListener('keydown', requestFullscreenAfterGesture, true);
    }
    document.addEventListener('visibilitychange', enterFullscreenForCurrentPage);
    document.addEventListener('resume', enterFullscreenForCurrentPage);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);

    return () => {
      window.cancelAnimationFrame(viewportFrame);
      window.removeEventListener('focus', enterFullscreenForCurrentPage);
      window.removeEventListener('pageshow', enterFullscreenForCurrentPage);
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', enterFullscreenForCurrentPage);
      if (requestNativeFullscreen) {
        window.removeEventListener('pointerdown', requestFullscreenAfterGesture, true);
        window.removeEventListener('touchstart', requestFullscreenAfterGesture, true);
        window.removeEventListener('click', requestFullscreenAfterGesture, true);
        window.removeEventListener('keydown', requestFullscreenAfterGesture, true);
      }
      document.removeEventListener('visibilitychange', enterFullscreenForCurrentPage);
      document.removeEventListener('resume', enterFullscreenForCurrentPage);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
    };
  }, [page, settings.darkMode, settings.landscapeRatio]);

  const activeMode = useMemo(() => getModeById(selectedMode), [selectedMode]);

  const cardPool = useMemo(() => {
    const sourceModes = getCardSourceModes(selectedMode);
    const filteredCards = cards.filter((card) => sourceModes.includes(card.mode));

    const mergedCards = mergeLocalAndRemoteCards(filteredCards, remoteCards, selectedMode);

    return mergedCards.filter((card) =>
      card.kind === 'duel'
        ? settings.includeDuelCards
        : card.kind === 'roundtable'
          ? settings.includeRoundtableCards
          : true,
    );
  }, [
    remoteCards,
    selectedMode,
    settings.includeDuelCards,
    settings.includeRoundtableCards,
  ]);

  const currentPlayer = players[game.playerIndex]?.name ?? 'Játékos';
  const targetPlayer = players[game.targetIndex]?.name ?? 'valaki';
  const participants = game.participantIndexes
    .map((index) => players[index])
    .filter(Boolean);
  const timerState = useMemo(() => sanitizeTimer(game.timer, game.card), [game.card, game.timer]);
  const cardText = (game.card?.text ?? 'Nincs betöltött kártya ehhez a módhoz.')
    .replaceAll('{player}', currentPlayer)
    .replaceAll('{target}', targetPlayer)
    .trim();
  const currentRoomRole = room?.rolesByPlayerId?.[currentRoomPlayerId] ?? null;
  const isRoomHost =
    currentRoomRole === roomRoles.host ||
    Boolean(room?.hostPlayerId && currentRoomPlayerId === room.hostPlayerId);
  const canControlRoomGame =
    !room || currentRoomRole === roomRoles.host || currentRoomRole === roomRoles.narrator;
  const isOnlineGuest = onlineStatus.mode === 'guest';

  const setCurrentSavedGameId = (savedGameId) => {
    activeSavedGameIdRef.current = savedGameId;
    setActiveSavedGameId(savedGameId);
  };

  const commitSavedGames = (nextSavedGames) => {
    const result = storeSavedGames(nextSavedGames, undefined, storageKeys.catalog);
    setSaveFailed(!result.ok);
    savedGamesRef.current = result.games;
    setSavedGames(result.games);
    return result.ok;
  };

  const persistCurrentGameNow = () => {
    const savedGameId = activeSavedGameIdRef.current;
    if (
      !settings.saveGames ||
      room ||
      page !== pages.game ||
      !savedGameId ||
      !game.card
    ) {
      return false;
    }

    const previous = savedGamesRef.current.find((entry) => entry.id === savedGameId) ?? null;
    const snapshot = createSavedGameSnapshot({
      id: savedGameId,
      players,
      modeId: selectedMode,
      game,
      cardOptions: {
        includeDuelCards: settings.includeDuelCards,
        includeRoundtableCards: settings.includeRoundtableCards,
      },
      renderedCardText: cardText,
      previous,
    });
    if (!snapshot) return false;

    return commitSavedGames(upsertSavedGame(savedGamesRef.current, snapshot));
  };

  persistCurrentGameRef.current = persistCurrentGameNow;

  useEffect(() => {
    persistCurrentGameRef.current?.();
  }, [
    activeSavedGameId,
    cardText,
    game,
    page,
    players,
    room,
    selectedMode,
    settings.includeDuelCards,
    settings.includeRoundtableCards,
    settings.saveGames,
  ]);

  useEffect(() => {
    const persistBeforeSuspension = () => persistCurrentGameRef.current?.();
    const persistWhenHidden = () => {
      if (document.visibilityState === 'hidden') persistBeforeSuspension();
    };

    window.addEventListener('pagehide', persistBeforeSuspension);
    document.addEventListener('visibilitychange', persistWhenHidden);
    return () => {
      window.removeEventListener('pagehide', persistBeforeSuspension);
      document.removeEventListener('visibilitychange', persistWhenHidden);
    };
  }, []);

  const broadcastSharedState = () => {
    if (!isRoomHost) return;

    const message = {
      type: onlineMessageTypes.state,
      state: { room, players, selectedMode, game: getLiveGameState(game) },
    };

    hostConnectionsRef.current.forEach((connection, playerId) => {
      if (!sendPeerMessage(connection, message)) {
        hostConnectionsRef.current.delete(playerId);
      }
    });
  };

  const clearPeerConnections = () => {
    hostConnectionsRef.current.forEach((connection) => {
      try {
        connection.close();
      } catch {
        // Ignore connection cleanup failures.
      }
    });
    hostConnectionsRef.current.clear();

    try {
      guestConnectionRef.current?.close();
    } catch {
      // Ignore connection cleanup failures.
    }
    guestConnectionRef.current = null;

    try {
      peerRef.current?.destroy();
    } catch {
      // Ignore peer cleanup failures.
    }
    peerRef.current = null;
    peerModeRef.current = 'offline';
  };

  const applySharedState = (sharedState, nextCurrentPlayerId = currentRoomPlayerId) => {
    const nextRoom = sanitizeRoom(sharedState?.room);
    const nextPlayers = sanitizePlayers(sharedState?.players, limits.roomParticipants);
    if (!nextRoom || !nextPlayers.some((p) => p.id === nextRoom.hostPlayerId) ||
        (nextCurrentPlayerId && !nextPlayers.some((p) => p.id === nextCurrentPlayerId))) return false;

    setRoom(nextRoom);
    setPlayers(nextPlayers);
    setSelectedMode(getModeById(sharedState.selectedMode).id);
    setGame(sanitizeGame(sharedState.game));
    if (nextCurrentPlayerId) {
      setCurrentRoomPlayerId(nextCurrentPlayerId);
    }
    return true;
  };

  const removeParticipantById = (playerId) => {
    setPlayers((currentPlayers) => currentPlayers.filter((player) => player.id !== playerId));
    setRoom((currentRoom) => removeRoomRole(currentRoom, playerId));
  };

  const closeRoomLocally = () => {
    clearPeerConnections();
    setOnlineStatus(defaultOnlineStatus);
    setPlayers(localPlayersRef.current ?? loadPlayers());
    setRoom(null);
    setCurrentRoomPlayerId(null);
    setGame(initialGame);
    setPage(pages.home);
  };

  const handleGuestMessage = (message, playerId, roomCode) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === onlineMessageTypes.state) {
      if (message.state?.room?.code === roomCode && applySharedState(message.state, playerId) &&
          message.state?.game?.card) {
        setPage(pages.game);
      }
      return;
    }

    if (message.type === onlineMessageTypes.removed) {
      closeRoomLocally();
      setOnlineStatus({
        mode: 'offline',
        state: 'removed',
        message: 'A házigazda eltávolított a szobából.',
      });
      return;
    }

    if (message.type === onlineMessageTypes.roomEnded) {
      closeRoomLocally();
      setOnlineStatus({
        mode: 'offline',
        state: 'ended',
        message: 'A házigazda befejezte a játékot.',
      });
    }
  };

  const attachGuestConnection = (connection, playerId, roomCode) => {
    guestConnectionRef.current = connection;
    const active = () => guestConnectionRef.current === connection && peerModeRef.current === 'guest';
    connection.on('data', (message) => {
      if (active() && connection.partyrushPlayerId === playerId) {
        handleGuestMessage(message, playerId, roomCode);
      }
    });
    connection.on('close', () => {
      if (active()) {
        setOnlineStatus({
          mode: 'guest',
          state: 'disconnected',
          message: 'Megszakadt a kapcsolat a házigazdával.',
        });
      }
    });
    connection.on('error', () => {
      if (!active()) return;
      setOnlineStatus({
        mode: 'guest',
        state: 'error',
        message: 'Nem sikerült tartani a kapcsolatot.',
      });
    });
  };

  const acceptOnlineParticipant = (connection, player) => {
    const current = latestStateRef.current;
    if (!current?.room) return;

    const nextPlayers = [...current.players, player].slice(0, limits.roomParticipants);
    const nextRoom = {
      ...current.room,
      rolesByPlayerId: {
        ...current.room.rolesByPlayerId,
        [player.id]: roomRoles.player,
      },
    };

    hostConnectionsRef.current.set(player.id, connection);
    connection.partyrushPlayerId = player.id;
    // Two joins can arrive before React commits the updated roster.
    latestStateRef.current = { ...current, room: nextRoom, players: nextPlayers };
    setPlayers(nextPlayers);
    setRoom(nextRoom);
    sendPeerMessage(connection, {
      type: onlineMessageTypes.joinAccepted,
      playerId: player.id,
      state: {
        room: nextRoom,
        players: nextPlayers,
        selectedMode: current.selectedMode,
        game: getLiveGameState(current.game),
      },
    });
  };

  const handleHostConnection = (connection) => {
    const hostPeer = peerRef.current;
    const active = () => peerModeRef.current === 'host' && peerRef.current === hostPeer;
    const removeDisconnectedParticipant = () => {
      if (!active()) return;
      const participantId = connection.partyrushPlayerId;
      if (!participantId || hostConnectionsRef.current.get(participantId) !== connection) return;

      hostConnectionsRef.current.delete(participantId);
      removeParticipantById(participantId);
      connection.partyrushPlayerId = null;
    };

    connection.on('data', (message) => {
      if (!active()) return;
      if (!message || typeof message !== 'object') return;

      if (message.type === onlineMessageTypes.joinRoom) {
        if (connection.partyrushPlayerId) {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRejected,
            message: 'Ez a kapcsolat már belépett a szobába.',
          });
          return;
        }

        const current = latestStateRef.current;
        const safeCode = sanitizeRoomCode(message.code);
        const safeName = sanitizeText(message.player?.name, limits.playerNameLength);
        const requestedPlayerId = sanitizeId(message.player?.id, 'player');

        if (!current?.room || safeCode !== current.room.code) {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRejected,
            message: 'Nincs ilyen aktív szoba.',
          });
          return;
        }

        if (!safeName) {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRejected,
            message: 'Adj meg egy nevet.',
          });
          return;
        }

        if (current.players.length >= limits.roomParticipants) {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRejected,
            message: 'A szoba megtelt.',
          });
          return;
        }

        const alreadyExists = current.players.some(
          (player) =>
            player.id === requestedPlayerId ||
            player.name.toLocaleLowerCase('hu-HU') === safeName.toLocaleLowerCase('hu-HU'),
        );

        if (alreadyExists) {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRejected,
            message: 'Ez a név már szerepel a szobában.',
          });
          return;
        }

        acceptOnlineParticipant(connection, {
          id: requestedPlayerId,
          name: safeName,
        });
        return;
      }

      if (message.type === onlineMessageTypes.control) {
        const participantId = connection.partyrushPlayerId;
        if (!participantId || hostConnectionsRef.current.get(participantId) !== connection ||
            !latestStateRef.current?.game?.card) return;
        const role = latestStateRef.current?.room?.rolesByPlayerId?.[participantId];
        if (role === roomRoles.narrator) {
          if (message.action === 'next') {
            advanceGameRef.current?.();
          }

          if (message.action === 'timer-toggle') {
            toggleTimerRef.current?.();
          }
        }
        return;
      }

      if (message.type === onlineMessageTypes.leave) {
        removeDisconnectedParticipant();
        connection.close();
      }
    });

    connection.on('close', removeDisconnectedParticipant);
    connection.on('error', () => {
      try {
        connection.close();
      } finally {
        removeDisconnectedParticipant();
      }
    });
  };

  useEffect(() => {
    if (!room || !isRoomHost) return undefined;

    const peerId = createRoomPeerId(room.code);
    if (peerRef.current && peerModeRef.current === 'host' && peerRef.current.id === peerId) {
      return undefined;
    }

    clearPeerConnections();
    peerModeRef.current = 'host';
    const peer = new Peer(peerId, { debug: 0 });
    let reconnectTimer = 0;
    peerRef.current = peer;
    setOnlineStatus({
      mode: 'host',
      state: 'connecting',
      message: 'Online szoba indítása...',
    });

    peer.on('open', () => {
      setOnlineStatus({
        mode: 'host',
        state: 'ready',
        message: 'Online szoba aktív',
      });
    });

    peer.on('connection', handleHostConnection);

    peer.on('disconnected', () => {
      setOnlineStatus({
        mode: 'host',
        state: 'connecting',
        message: 'Kapcsolat helyreállítása...',
      });
      window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(() => {
        if (peerRef.current !== peer || peer.destroyed) return;
        try {
          peer.reconnect();
        } catch {
          setOnlineStatus({
            mode: 'host',
            state: 'error',
            message: 'A szoba kapcsolata megszakadt.',
          });
        }
      }, 1500);
    });

    peer.on('error', (error) => {
      if (error?.type === 'unavailable-id') {
        setRoom((currentRoom) => {
          if (!currentRoom) return currentRoom;
          const nextCode = createRoomCode();
          return {
            ...currentRoom,
            code: nextCode,
            peerId: createRoomPeerId(nextCode),
          };
        });
        setOnlineStatus({
          mode: 'host',
          state: 'connecting',
          message: 'Új kód készül...',
        });
        return;
      }

      setOnlineStatus({
        mode: 'host',
        state: 'error',
        message: 'Nem sikerült online szobát nyitni.',
      });
    });

    return () => {
      window.clearTimeout(reconnectTimer);
      if (peerRef.current === peer) {
        clearPeerConnections();
      }
    };
  }, [isRoomHost, room?.code]);

  useEffect(() => {
    if (isRoomHost) {
      broadcastSharedState();
    }
  }, [game, isRoomHost, players, room, selectedMode]);

  const addPlayer = (name) => {
    const safeName = sanitizeText(name, limits.playerNameLength);
    if (!safeName) return 'Adj meg egy nevet.';
    if (players.length >= limits.players) {
      return `Legfeljebb ${limits.players} játékost adhatsz hozzá.`;
    }

    const alreadyExists = players.some(
      (player) => player.name.toLocaleLowerCase('hu-HU') === safeName.toLocaleLowerCase('hu-HU'),
    );
    if (alreadyExists) return 'Ez a név már szerepel a játékosok között.';

    setPlayers((currentPlayers) => [
      ...currentPlayers,
      { id: createId('player'), name: safeName },
    ]);
    return null;
  };

  const removePlayer = (id) => {
    setPlayers((currentPlayers) =>
      currentPlayers.filter((player) => player.id !== id),
    );
    setRoom((currentRoom) => removeRoomRole(currentRoom, id));
    if (currentRoomPlayerId === id) {
      setCurrentRoomPlayerId(null);
    }
  };

  const createRoom = (hostName) => {
    const safeName = sanitizeText(hostName, limits.playerNameLength) || 'Házigazda';
    const hostId = createId('player');
    const code = createRoomCode();
    const nextRoom = {
      code,
      peerId: createRoomPeerId(code),
      hostPlayerId: hostId,
      rolesByPlayerId: {
        [hostId]: roomRoles.host,
      },
      createdAt: Date.now(),
    };

    setPlayers([{ id: hostId, name: safeName }]);
    setRoom(nextRoom);
    setCurrentRoomPlayerId(hostId);
    setGame(initialGame);
    return null;
  };

  const joinOnlineRoom = (code, name) =>
    new Promise((resolve) => {
      const safeCode = sanitizeRoomCode(code);
      const safeName = sanitizeText(name, limits.playerNameLength);

      if (safeCode.length !== 6) {
        resolve('Adj meg egy 6 jegyű kódot.');
        return;
      }

      if (!safeName) {
        resolve('Adj meg egy nevet.');
        return;
      }

      clearPeerConnections();
      setOnlineStatus({
        mode: 'guest',
        state: 'connecting',
        message: 'Csatlakozás a szobához...',
      });

      const playerId = createId('player');
      const peer = new Peer(undefined, { debug: 0 });
      let settled = false;
      let timeoutId = null;

      const finish = (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (peerRef.current !== peer) {
          resolve(error ?? 'A csatlakozás megszakadt.');
          return;
        }
        if (error) {
          clearPeerConnections();
          setOnlineStatus({
            mode: 'offline',
            state: 'error',
            message: error,
          });
        }
        resolve(error ?? null);
      };

      peerRef.current = peer;
      peerModeRef.current = 'guest';
      timeoutId = window.setTimeout(() => {
        finish('Nem sikerült csatlakozni ehhez a kódhoz.');
      }, 15000);

      peer.on('open', () => {
        const connection = peer.connect(createRoomPeerId(safeCode), {
          reliable: true,
          metadata: {
            playerId,
            name: safeName,
          },
        });

        attachGuestConnection(connection, playerId, safeCode);

        connection.on('open', () => {
          sendPeerMessage(connection, {
            type: onlineMessageTypes.joinRoom,
            code: safeCode,
            player: {
              id: playerId,
              name: safeName,
            },
          });
        });

        connection.on('error', () => {
          finish('Nem sikerült kapcsolódni a házigazdához.');
        });

        connection.on('close', () => {
          finish('A házigazda nem érhető el ezzel a kóddal.');
        });

        connection.on('data', (message) => {
          if (settled || guestConnectionRef.current !== connection || peerModeRef.current !== 'guest') return;
          if (message?.type === onlineMessageTypes.joinAccepted) {
            if (message.state?.room?.code !== safeCode || !applySharedState(message.state, playerId)) {
              finish('A szoba adatai érvénytelenek.');
              return;
            }
            connection.partyrushPlayerId = playerId;
            setOnlineStatus({
              mode: 'guest',
              state: 'ready',
              message: 'Csatlakozva',
            });
            setPage(message.state?.game?.card ? pages.game : pages.room);
            finish(null);
            return;
          }

          if (message?.type === onlineMessageTypes.joinRejected) {
            finish(sanitizeText(message.message, 120) || 'A csatlakozás elutasítva.');
          }
        });
      });

      peer.on('error', (error) => {
        if (error?.type === 'peer-unavailable') {
          finish('Nincs aktív szoba ezzel a kóddal.');
          return;
        }

        finish('Nem sikerült online kapcsolatot nyitni.');
      });
    });

  const joinRoom = (code, name) => {
    const safeCode = sanitizeRoomCode(code);
    const safeName = sanitizeText(name, limits.playerNameLength);

    if (!room || safeCode !== room.code || !isRoomHost) {
      return joinOnlineRoom(safeCode, safeName);
    }

    if (!safeName) {
      return 'Adj meg egy nevet.';
    }

    if (players.length >= limits.roomParticipants) {
      return 'A szoba megtelt.';
    }

    const alreadyExists = players.some(
      (player) => player.name.toLocaleLowerCase('hu-HU') === safeName.toLocaleLowerCase('hu-HU'),
    );

    if (alreadyExists) {
      return 'Ez a név már szerepel a szobában.';
    }

    const newPlayer = { id: createId('player'), name: safeName };
    const keepHostView = room.rolesByPlayerId?.[currentRoomPlayerId] === roomRoles.host;

    setPlayers((currentPlayers) => [...currentPlayers, newPlayer].slice(0, limits.roomParticipants));
    setRoom((currentRoom) => {
      if (!currentRoom) return currentRoom;
      return {
        ...currentRoom,
        rolesByPlayerId: {
          ...currentRoom.rolesByPlayerId,
          [newPlayer.id]: roomRoles.player,
        },
      };
    });

    if (!keepHostView) {
      setCurrentRoomPlayerId(newPlayer.id);
    }

    return null;
  };

  const setParticipantRole = (playerId, role) => {
    if (!isRoomHost || !Object.values(roomRoles).includes(role) || role === roomRoles.host) return;

    setRoom((currentRoom) => {
      if (!currentRoom || currentRoom.hostPlayerId === playerId) return currentRoom;
      const nextRoles = Object.fromEntries(
        Object.entries(currentRoom.rolesByPlayerId).map(([id, currentRole]) => [
          id,
          role === roomRoles.narrator && currentRole === roomRoles.narrator
            ? roomRoles.player
            : currentRole,
        ]),
      );

      return {
        ...currentRoom,
        rolesByPlayerId: {
          ...nextRoles,
          [playerId]: role,
          [currentRoom.hostPlayerId]: roomRoles.host,
        },
      };
    });
  };

  const removeParticipant = (playerId) => {
    if (!isRoomHost || room?.hostPlayerId === playerId) return;

    const onlineConnection = hostConnectionsRef.current.get(playerId);
    if (onlineConnection) {
      sendPeerMessage(onlineConnection, {
        type: onlineMessageTypes.removed,
      });
      try {
        onlineConnection.close();
      } catch {
        // Ignore stale connection cleanup.
      }
      hostConnectionsRef.current.delete(playerId);
    }

    setPlayers((currentPlayers) => currentPlayers.filter((player) => player.id !== playerId));
    setRoom((currentRoom) => removeRoomRole(currentRoom, playerId));

    if (currentRoomPlayerId === playerId) {
      setCurrentRoomPlayerId(null);
      setGame(initialGame);
      setPage(pages.home);
    }
  };

  const leaveRoomNow = () => {
    setPendingConfirmation(null);

    if (!room || !currentRoomPlayerId) {
      setGame(initialGame);
      setPage(pages.home);
      return;
    }

    if (isRoomHost) {
      finishRoomNow();
      return;
    }

    if (isOnlineGuest) {
      sendPeerMessage(guestConnectionRef.current, {
        type: onlineMessageTypes.leave,
      });
      clearPeerConnections();
      setOnlineStatus(defaultOnlineStatus);
    }

    setPlayers(localPlayersRef.current ?? loadPlayers());
    setRoom(null);
    setCurrentRoomPlayerId(null);
    setGame(initialGame);
    setPage(pages.home);
  };

  const requestLeaveRoom = () => {
    if (isRoomHost) {
      setPendingConfirmation('finish-room');
      return;
    }

    setPendingConfirmation('leave-room');
  };

  const finishRoomNow = () => {
    if (!isRoomHost) {
      setPendingConfirmation(null);
      return;
    }

    hostConnectionsRef.current.forEach((connection) => {
      sendPeerMessage(connection, {
        type: onlineMessageTypes.roomEnded,
      });
    });
    setPendingConfirmation(null);
    closeRoomLocally();
  };

  const finishRoomGame = () => {
    if (!isRoomHost) return;
    setPendingConfirmation('finish-room');
  };

  const startGame = () => {
    if (room && !isRoomHost) return;
    if (players.length < 2 || cardPool.length === 0) return;
    void lockGameFullscreen({ requestNative: shouldRequestNativeGameFullscreen() }).then(() =>
      lockSelectedOrientation(settings.landscapeRatio),
    );
    const picked = pickRandomCard(cardPool, []);
    const playerOrder = shufflePlayerIndexes(players);
    const firstPlayerIndex = playerOrder[0] ?? 0;
    const nextGame = {
      ...initialGame,
      playerOrder,
      playerIndex: firstPlayerIndex,
      targetIndex: pickTargetIndex(players, firstPlayerIndex),
      participantIndexes: getParticipantIndexes(picked.card, players, firstPlayerIndex),
      card: picked.card,
      usedIds: picked.usedIds,
      timer: createTimerState(picked.card),
    };
    setCurrentSavedGameId(settings.saveGames && !room ? createSavedGameId() : null);
    setGame(nextGame);
    playFeedback();
    setPage(pages.game);
  };

  const advanceGame = () => {
    if (!canControlRoomGame) return;
    if (isOnlineGuest) {
      sendPeerMessage(guestConnectionRef.current, {
        type: onlineMessageTypes.control,
        action: 'next',
      });
      playFeedback();
      return;
    }

    if (players.length < 2 || cardPool.length === 0) return;
    const playerOrder =
      game.playerOrder.length === players.length
        ? game.playerOrder
        : shufflePlayerIndexes(players);
    if (playerOrder.length === 0) return;

    const currentOrderPosition = Number.isInteger(game.orderPosition)
      ? game.orderPosition
      : Math.max(0, playerOrder.indexOf(game.playerIndex));
    const nextOrderPosition = (currentOrderPosition + 1) % playerOrder.length;
    const nextPlayerIndex = playerOrder[nextOrderPosition] ?? 0;
    const picked = pickRandomCard(cardPool, game.usedIds);

    setGame({
      playerOrder,
      orderPosition: nextOrderPosition,
      playerIndex: nextPlayerIndex,
      targetIndex: pickTargetIndex(players, nextPlayerIndex),
      participantIndexes: getParticipantIndexes(picked.card, players, nextPlayerIndex),
      card: picked.card,
      usedIds: picked.usedIds,
      timer: createTimerState(picked.card),
    });
    playFeedback();
  };

  advanceGameRef.current = advanceGame;

  const toggleTimer = () => {
    if (!canControlRoomGame) return;

    if (isOnlineGuest) {
      sendPeerMessage(guestConnectionRef.current, {
        type: onlineMessageTypes.control,
        action: 'timer-toggle',
      });
      playFeedback();
      return;
    }

    setGame((currentGame) => toggleTimerState(currentGame));
    playFeedback();
  };

  toggleTimerRef.current = toggleTimer;

  const clearData = () => {
    setPendingConfirmation(null);
    catalogRequest.current = null;
    setRemoteCards([]);
    Object.values(storageKeys).forEach((key) => removeStoredKey(key));
    try {
      Object.keys(sessionStorage).filter((key) => key.startsWith('partyrush.darkroom.')).forEach((key) => sessionStorage.removeItem(key));
    } catch {
      // Browser storage may be unavailable; in-memory data is still reset.
    }
    clearStoredRoomState();
    clearPeerConnections();
    setOnlineStatus(defaultOnlineStatus);
    setPlayers([]);
    localPlayersRef.current = [];
    savedGamesRef.current = [];
    setSavedGames([]);
    setSaveFailed(false);
    setCurrentSavedGameId(null);
    setSavedGamePendingDeleteId(null);
    removeStoredKey(legacyStorageKeys.customCards);
    setSettings(defaultSettings);
    setSelectedMode('classic');
    setGame(initialGame);
    setRoom(null);
    setCurrentRoomPlayerId(null);
    setPage(pages.home);
  };

  const toggleSetting = (key, value) => {
    setSettings((currentSettings) => ({
      ...currentSettings,
      [key]: value,
    }));
  };

  const changeLandscapeRatio = async (ratio) => {
    const normalizedRatio = normalizeLandscapeRatio(ratio);
    if (!normalizedRatio) return settings.landscapeRatio;

    const nextRatio = toggleLandscapeRatio(settings.landscapeRatio, normalizedRatio);
    setSettings((currentSettings) => ({
      ...currentSettings,
      landscapeRatio: nextRatio,
    }));

    if (nextRatio && !Capacitor.isNativePlatform()) {
      await enterAppFullscreen({ persistGame: false, requestNative: true });
    }

    await lockSelectedOrientation(nextRatio);
    refreshFullscreenViewport();
    window.setTimeout(refreshFullscreenViewport, 180);
    return nextRatio;
  };

  const goToStartFlow = () => {
    if (room && players.length < 2) {
      setPage(pages.room);
      return;
    }

    setPage(players.length >= 2 ? pages.modes : pages.players);
  };

  const resumeSavedGame = (savedGameId) => {
    const savedGame = savedGamesRef.current.find((entry) => entry.id === savedGameId);
    if (!savedGame || savedGame.players.length < 2 || !savedGame.game.card || room) {
      return false;
    }

    const resumedPlayers = sanitizePlayers(savedGame.players);
    const resumedGame = sanitizeGame(savedGame.game);
    if (resumedPlayers.length < 2 || !resumedGame.card) return false;

    localPlayersRef.current = resumedPlayers;
    setPlayers(resumedPlayers);
    setSelectedMode(getModeById(savedGame.modeId).id);
    setSettings((currentSettings) => ({
      ...currentSettings,
      includeDuelCards: savedGame.cardOptions.includeDuelCards,
      includeRoundtableCards: savedGame.cardOptions.includeRoundtableCards,
    }));
    setGameExitSettingsOpen(false);
    setPendingConfirmation(null);
    setCurrentSavedGameId(savedGame.id);
    setGame(resumedGame);
    void lockGameFullscreen({ requestNative: shouldRequestNativeGameFullscreen() }).then(() =>
      lockSelectedOrientation(settings.landscapeRatio),
    );
    playFeedback();
    setPage(pages.game);
    return true;
  };

  const requestDeleteSavedGame = (savedGameId) => {
    if (!savedGamesRef.current.some((entry) => entry.id === savedGameId)) return;
    setSavedGamePendingDeleteId(savedGameId);
    setPendingConfirmation('delete-saved-game');
  };

  const deleteSavedGameNow = () => {
    if (!savedGamePendingDeleteId) {
      setPendingConfirmation(null);
      return;
    }

    const nextSavedGames = deleteSavedGame(
      savedGamesRef.current,
      savedGamePendingDeleteId,
    );
    commitSavedGames(nextSavedGames);
    if (activeSavedGameIdRef.current === savedGamePendingDeleteId) {
      setCurrentSavedGameId(null);
    }
    setSavedGamePendingDeleteId(null);
    setPendingConfirmation(null);
  };

  const exitGameToHomeNow = () => {
    setGameExitSettingsOpen(false);
    setPendingConfirmation(null);

    if (room && !isRoomHost) {
      leaveRoomNow();
      return;
    }

    persistCurrentGameRef.current?.();
    setCurrentSavedGameId(null);
    setGame(initialGame);
    setPage(pages.home);
  };

  const restoreGameFullscreenNow = () => {
    refreshFullscreenViewport();
    void lockGameFullscreen({ requestNative: shouldRequestNativeGameFullscreen() }).then(() =>
      lockSelectedOrientation(settings.landscapeRatio),
    );
    window.setTimeout(refreshFullscreenViewport, 80);
    window.setTimeout(() => {
      refreshFullscreenViewport();
      void lockGameFullscreen({ requestNative: shouldRequestNativeGameFullscreen() }).then(() =>
        lockSelectedOrientation(settings.landscapeRatio),
      );
    }, 220);
  };

  const cancelPendingConfirmation = () => {
    const shouldRestoreFullscreen = page === pages.game;
    setGameExitSettingsOpen(false);
    setSavedGamePendingDeleteId(null);
    setPendingConfirmation(null);

    if (shouldRestoreFullscreen) {
      restoreGameFullscreenNow();
    }
  };

  const requestGameBackExit = () => {
    if (page !== pages.game || pendingConfirmation) return false;

    setGameExitSettingsOpen(false);
    setPendingConfirmation(room && isRoomHost ? 'finish-room' : 'exit-game');
    return true;
  };

  const gameExitSettingsAction = (
    <button
      type="button"
      className={`confirm-dialog-settings-button${
        gameExitSettingsOpen ? ' confirm-dialog-settings-button--active' : ''
      }`}
      aria-label={
        gameExitSettingsOpen
          ? 'Játéknézet beállításainak bezárása'
          : 'Játéknézet beállítása'
      }
      aria-expanded={gameExitSettingsOpen}
      aria-controls="game-exit-layout-settings"
      title="Játéknézet beállítása"
      onClick={() => setGameExitSettingsOpen((open) => !open)}
    >
      <Settings aria-hidden="true" />
    </button>
  );

  const gameExitSettingsPanel = gameExitSettingsOpen ? (
    <div id="game-exit-layout-settings">
      <LandscapeRatioPicker
        compact
        value={settings.landscapeRatio}
        onChange={(ratio) => void changeLandscapeRatio(ratio)}
      />
    </div>
  ) : null;

  useEffect(() => {
    if (page !== pages.game) return undefined;

    const nativePlatform = Capacitor.isNativePlatform();
    gameWasBackgroundedRef.current = false;

    if (!nativePlatform && !gameHistoryGuardRef.current) {
      window.history.pushState({ enMegSosemGameGuard: true }, '', window.location.href);
      gameHistoryGuardRef.current = true;
    }

    const keepGameHistoryGuard = () => {
      window.history.pushState({ enMegSosemGameGuard: true }, '', window.location.href);
    };

    const requestGameExitAndKeepGuard = () => {
      const didOpenConfirmation = requestGameBackExit();
      keepGameHistoryGuard();
      return didOpenConfirmation;
    };

    const handlePopState = () => {
      requestGameExitAndKeepGuard();
    };

    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (requestGameBackExit()) {
        event.preventDefault();
      }
    };

    const handleFullscreenChange = () => {
      const hasNativeFullscreen = Boolean(getFullscreenElement());

      if (hasNativeFullscreen) return;

      refreshFullscreenViewport();

      if (!getFallbackFullscreen()) {
        requestGameExitAndKeepGuard();
      }
    };

    const markGameBackgrounded = () => {
      gameWasBackgroundedRef.current = true;
    };

    const handleVisibilityForFullscreenExit = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') {
        markGameBackgrounded();
        return;
      }

      if (gameWasBackgroundedRef.current) {
        gameWasBackgroundedRef.current = false;
        requestGameExitAndKeepGuard();
      }
    };

    let nativeAppStateHandle;
    let nativeListenerDisposed = false;

    if (nativePlatform) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) {
          markGameBackgrounded();
          return;
        }

        handleVisibilityForFullscreenExit();
      }).then((handle) => {
        if (nativeListenerDisposed) {
          void handle.remove();
          return;
        }
        nativeAppStateHandle = handle;
      });
    } else {
      window.addEventListener('popstate', handlePopState);
      document.addEventListener('fullscreenchange', handleFullscreenChange);
      document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.addEventListener('MSFullscreenChange', handleFullscreenChange);
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', markGameBackgrounded);
    window.addEventListener('focus', handleVisibilityForFullscreenExit);
    window.addEventListener('pageshow', handleVisibilityForFullscreenExit);
    document.addEventListener('visibilitychange', handleVisibilityForFullscreenExit);

    return () => {
      nativeListenerDisposed = true;
      void nativeAppStateHandle?.remove();
      if (!nativePlatform) {
        window.removeEventListener('popstate', handlePopState);
        document.removeEventListener('fullscreenchange', handleFullscreenChange);
        document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
        document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
      }
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', markGameBackgrounded);
      window.removeEventListener('focus', handleVisibilityForFullscreenExit);
      window.removeEventListener('pageshow', handleVisibilityForFullscreenExit);
      document.removeEventListener('visibilitychange', handleVisibilityForFullscreenExit);
    };
  }, [isRoomHost, page, pendingConfirmation, room]);

  const backFromRoom = () => {
    if (room) {
      requestLeaveRoom();
      return;
    }

    setPage(pages.home);
  };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;

    let backButtonHandle;
    let listenerDisposed = false;

    void CapacitorApp.addListener('backButton', () => {
      if (page === pages.darkroom) {
        if (!darkroomRef.current?.handleBack()) chooseGame('chooser');
        return;
      }
      if (pendingConfirmation) {
        cancelPendingConfirmation();
        return;
      }

      if (page === pages.game) {
        requestGameBackExit();
        return;
      }

      if (page === pages.room) {
        backFromRoom();
        return;
      }

      if (page === pages.modes) {
        setPage(room ? pages.room : pages.players);
        return;
      }

      if (page === pages.gameSelect) {
        setPage(pages.settings);
        return;
      }

      if (
        page === pages.players ||
        page === pages.settings ||
        page === pages.savedGames
      ) {
        setPage(pages.home);
        return;
      }

      void CapacitorApp.minimizeApp();
    }).then((handle) => {
      if (listenerDisposed) {
        void handle.remove();
        return;
      }
      backButtonHandle = handle;
    });

    return () => {
      listenerDisposed = true;
      void backButtonHandle?.remove();
    };
  }, [page, pendingConfirmation, room]);

  const immersivePages = new Set(Object.values(pages));
  const savedGamePendingDelete = savedGames.find(
    (entry) => entry.id === savedGamePendingDeleteId,
  );

  return (
    <>
    {page === pages.darkroom ? (
      <GameLoadBoundary onBack={() => chooseGame('chooser')}>
        <Suspense fallback={<main className="grid min-h-dvh place-items-center bg-[#120b18] text-white" role="status">Darkroom betöltése…</main>}>
          <DarkroomPage ref={darkroomRef} onChooseGame={() => chooseGame('chooser')} />
        </Suspense>
      </GameLoadBoundary>
    ) : (
    <Layout
      darkMode={settings.darkMode}
      gameMode={page === pages.game}
      immersiveMode={immersivePages.has(page)}
      devMotion={isDevMotionBuild}
      landscapeRatio={settings.landscapeRatio}
    >
      <div key={page} className={`app-page-stage app-page-stage--${page}`}>
      {page === pages.home ? (
        <HomePage
          playersCount={players.length}
          saveFailed={saveFailed}
          savedGamesCount={savedGames.length}
          onStart={goToStartFlow}
          onPlayers={() => setPage(pages.players)}
          onSavedGames={() => setPage(pages.savedGames)}
          onSettings={() => setPage(pages.settings)}
          appDownloadUrl={
            isNativeAppBuild || Capacitor.isNativePlatform()
              ? null
              : isDevPagesBuild
                ? `${import.meta.env.BASE_URL}Az-ivos-jatek-dev.apk`
                : androidDownloadUrl
          }
          appUpdate={appUpdate}
          onInstallUpdate={installUpdate}
        />
      ) : null}

      {page === pages.players ? (
        <PlayersPage
          players={players}
          onAdd={addPlayer}
          onRemove={removePlayer}
          onRoom={() => setPage(pages.room)}
          onNext={() => setPage(pages.modes)}
          onBack={() => setPage(pages.home)}
        />
      ) : null}

      {page === pages.room ? (
        <RoomPage
          room={room}
          players={players}
          currentParticipantId={currentRoomPlayerId}
          maxParticipants={limits.roomParticipants}
          onCreateRoom={createRoom}
          onJoinRoom={joinRoom}
          onSetRole={setParticipantRole}
          onRemoveParticipant={removeParticipant}
          onLeaveRoom={requestLeaveRoom}
          onFinishRoom={finishRoomGame}
          onStartGame={() => setPage(pages.modes)}
          onlineStatus={onlineStatus}
          onBack={backFromRoom}
        />
      ) : null}

      {page === pages.modes ? (
        <ModeSelectPage
          selectedMode={selectedMode}
          playersCount={players.length}
          onSelectMode={setSelectedMode}
          onStartGame={startGame}
          onBack={() => setPage(room ? pages.room : pages.players)}
        />
      ) : null}

      {page === pages.game ? (
        <GamePage
          currentPlayer={currentPlayer}
          participants={participants}
          mode={activeMode}
          card={game.card}
          cardText={cardText}
          timerState={timerState}
          canControlGame={canControlRoomGame}
          canControlTimer={canControlRoomGame}
          isHost={isRoomHost}
          canFinishGame={isRoomHost}
          onNext={advanceGame}
          onToggleTimer={toggleTimer}
          onFinishGame={finishRoomGame}
        />
      ) : null}

      {page === pages.settings ? (
        <SettingsPage
          settings={settings}
          onRefreshCatalog={refreshCatalog}
          onToggle={toggleSetting}
          onLandscapeRatioChange={changeLandscapeRatio}
          onClearData={() => setPendingConfirmation('clear-data')}
          onChooseGame={() => setPage(pages.gameSelect)}
          onBack={() => setPage(pages.home)}
        />
      ) : null}

      {page === pages.gameSelect ? (
        <GameSelectPage
          onOpenGame={(gameId) => {
            if (gameId === 'darkroom' && room) {
              setPendingConfirmation('switch-darkroom');
            } else if (gameId === 'drinking' || gameId === 'darkroom') chooseGame(gameId);
          }}
          onBack={() => setPage(pages.settings)}
        />
      ) : null}

      {page === pages.savedGames ? (
        <SavedGamesPage
          savedGames={savedGames}
          savingEnabled={settings.saveGames}
          onResume={resumeSavedGame}
          onDelete={requestDeleteSavedGame}
          onBack={() => setPage(pages.home)}
        />
      ) : null}
      </div>

      {pendingConfirmation === 'switch-darkroom' ? (
        <ConfirmDialog
          title="Átlépsz a Darkroomba?"
          description={isRoomHost ? 'A jelenlegi ivós szobát ezzel lezárod minden játékosnak.' : 'Ezzel kilépsz a jelenlegi ivós szobából.'}
          confirmLabel="Átlépek"
          onCancel={cancelPendingConfirmation}
          onConfirm={() => { leaveRoomNow(); chooseGame('darkroom'); }}
        />
      ) : null}

      {pendingConfirmation === 'finish-room' ? (
        <ConfirmDialog
          title="Befejezed a szobát?"
          description="Ez lezárja a játékot, bezárja a szobát, és minden csatlakozott játékost visszaküld a kezdőlapra."
          confirmLabel="Befejezés"
          onCancel={cancelPendingConfirmation}
          onConfirm={finishRoomNow}
          headerAction={page === pages.game ? gameExitSettingsAction : null}
        >
          {page === pages.game ? gameExitSettingsPanel : null}
        </ConfirmDialog>
      ) : null}

      {pendingConfirmation === 'leave-room' ? (
        <ConfirmDialog
          title="Kilépsz a szobából?"
          description="Ezzel elhagyod a szobát, és visszakerülsz a kezdőlapra. A többiek játéka ettől még folytatódhat."
          confirmLabel="Kilépés"
          onCancel={cancelPendingConfirmation}
          onConfirm={leaveRoomNow}
        />
      ) : null}

      {pendingConfirmation === 'exit-game' ? (
        <ConfirmDialog
          title="Kilépsz a játékból?"
          description={
            room && !isRoomHost
              ? 'Ezzel kilépsz a szobából, és visszakerülsz a kezdőlapra.'
              : 'Ezzel megszakítod a jelenlegi játék nézetet, és visszakerülsz a kezdőlapra.'
          }
          confirmLabel="Kilépés"
          onCancel={cancelPendingConfirmation}
          onConfirm={exitGameToHomeNow}
          headerAction={gameExitSettingsAction}
        >
          {gameExitSettingsPanel}
        </ConfirmDialog>
      ) : null}

      {pendingConfirmation === 'clear-data' ? (
        <ConfirmDialog
          title="Törlöd az összes adatot?"
          description="Ez végleg törli a játékosokat és a korábbi játékokat, majd visszaállítja az alapbeállításokat."
          confirmLabel="Adatok törlése"
          onCancel={cancelPendingConfirmation}
          onConfirm={clearData}
        />
      ) : null}

      {pendingConfirmation === 'delete-saved-game' ? (
        <ConfirmDialog
          title="Törlöd ezt a mentést?"
          description={`A ${
            savedGamePendingDelete
              ? getModeById(savedGamePendingDelete.modeId).name
              : 'kiválasztott'
          } játék mentése és a kijátszott kártyák előzménye végleg törlődik.`}
          confirmLabel="Mentés törlése"
          onCancel={cancelPendingConfirmation}
          onConfirm={deleteSavedGameNow}
        />
      ) : null}
    </Layout>
    )}
    {introState ? <AppIntro leaving={introState === 'leaving'} /> : null}
    </>
  );
}
