(function attachDailyBibleReader(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.DailyBibleReader = api;
  if (root.document) {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      if (root.DBRBoot && typeof root.DBRBoot.coreStarted === "function") root.DBRBoot.coreStarted();
      api.init().catch(api.handleFatalError);
    };
    // The script is the final body asset, so the application DOM already exists even
    // while WebKit still reports readyState="loading". Start now; the event listener is
    // only a fallback for tests or an unexpectedly moved script tag.
    if (root.document.getElementById("appMain")) start();
    else if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", start, {once: true});
    else start();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function dailyBibleReaderFactory(root) {
  "use strict";

  const DAY_MS = 86400000;
  const CLIENT_BUILD_ID = "__DBR_BUILD_ID__";
  const CLIENT_DELIVERY_MODE = "__DBR_DELIVERY_MODE__";
  const DB_NAME = "dailyBibleReaderPilot";
  const DB_VERSION = 4;
  const BOOTSTRAP_CACHE_KEY = "__app-bootstrap__";
  const BOOTSTRAP_CACHE_SCHEMA = "bootstrap-cache/v1";
  const HOT_READING_COUNT = 2;
  const SCRIPTURE_RETRY_DELAY_MS = 350;
  const RETRYABLE_SCRIPTURE_CODES = new Set([
    "BRIDGE_UNAVAILABLE",
    "ESV_INVALID_RESPONSE",
    "ESV_UNAVAILABLE",
    "SERVER_ERROR",
    "SERVER_TIMEOUT",
    "SERVER_UNAVAILABLE"
  ]);
  const READING_PREPARATION_SCHEMA = "reading-preparation/v1";
  const STARTUP_TIMING_SCHEMA = "startup-timing/v1";
  const STARTUP_MILESTONE_ORDER = [
    "shellVisible",
    "applicationCodeLoaded",
    "cachedCalendarVisible",
    "calendarVisible",
    "authorizationConfirmed",
    "freshDataSynchronized",
    "scriptureVisible"
  ];
  const STORE_DEFINITIONS = {
    calendarCompletion: "readingId",
    scriptureCache: "cacheKey",
    privateContent: "readingId",
    commentOutbox: "clientRequestId",
    commentDrafts: "draftKey",
    commentSnapshot: "commentId",
    commentEvents: "eventId",
    deviceCredentials: "credentialId"
  };
  const BOOK_NAMES = {
    GEN: "Genesis", EXO: "Exodus", LEV: "Leviticus", NUM: "Numbers", DEU: "Deuteronomy",
    JOS: "Joshua", JDG: "Judges", RUT: "Ruth", "1SA": "1 Samuel", "2SA": "2 Samuel",
    "1KI": "1 Kings", "2KI": "2 Kings", "1CH": "1 Chronicles", "2CH": "2 Chronicles",
    EZR: "Ezra", NEH: "Nehemiah", EST: "Esther", JOB: "Job", PSA: "Psalms", PRO: "Proverbs",
    ECC: "Ecclesiastes", SNG: "Song of Solomon", ISA: "Isaiah", JER: "Jeremiah", LAM: "Lamentations",
    EZK: "Ezekiel", DAN: "Daniel", HOS: "Hosea", JOL: "Joel", AMO: "Amos", OBA: "Obadiah",
    JON: "Jonah", MIC: "Micah", NAM: "Nahum", HAB: "Habakkuk", ZEP: "Zephaniah", HAG: "Haggai",
    ZEC: "Zechariah", MAL: "Malachi", MAT: "Matthew", MRK: "Mark", LUK: "Luke", JHN: "John",
    ACT: "Acts", ROM: "Romans", "1CO": "1 Corinthians", "2CO": "2 Corinthians", GAL: "Galatians",
    EPH: "Ephesians", PHP: "Philippians", COL: "Colossians", "1TH": "1 Thessalonians",
    "2TH": "2 Thessalonians", "1TI": "1 Timothy", "2TI": "2 Timothy", TIT: "Titus", PHM: "Philemon",
    HEB: "Hebrews", JAS: "James", "1PE": "1 Peter", "2PE": "2 Peter", "1JN": "1 John",
    "2JN": "2 John", "3JN": "3 John", JUD: "Jude", REV: "Revelation"
  };
  const FALLBACK_ESV_NOTICE = "Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved. The ESV text may not be quoted in any publication made available to the public by a Creative Commons license. The ESV may not be translated into any other language.\n\nUsers may not copy or download more than 500 verses of the ESV Bible or more than one half of any book of the ESV Bible.";

  const state = {
    adapter: null,
    activeCalendarDate: null,
    authorizationPromise: null,
    lastAccessRecoveryFailureAt: 0,
    lastFatal: null,
    serverAccessConfirmed: false,
    bootstrap: null,
    calendarMonthDate: null,
    calendarParticipants: [],
    calendarSyncPromise: null,
    calendarWindow: null,
    comments: [],
    completionByReadingId: new Map(),
    completedReadingIds: new Set(),
    config: null,
    currentEntry: null,
    currentLibraryResource: null,
    currentPage: 0,
    policy: null,
    plan: null,
    libraryCatalog: null,
    preparedReadingIds: new Set(),
    prefetchScheduled: false,
    priorityPrefetchPromise: null,
    verifiedPreparation: null,
    privatePayloadByReadingId: new Map(),
    privatePayloadRequestByReadingId: new Map(),
    readerCode: "",
    readerCodeSubmitting: false,
    readingRevalidationById: new Map(),
    readingUnavailableId: null,
    readingLoadToken: 0,
    readerSessionEpoch: 0,
    schedule: null,
    selectedCalendarDate: null,
    session: null,
    store: null,
    sources: [],
    commentSyncToken: 0,
    scriptureRequestToken: 0,
    scriptureMemoryEpoch: 0,
    scriptureMemoryByReadingId: new Map(),
    scriptureRequestByReadingId: new Map(),
    verseOfDayMemoryByReadingId: new Map(),
    activeScripturePassageIndex: null,
    selectedVerseRequestToken: 0,
    currentScripture: null,
    currentVerseCommentary: null,
    currentHenrySourceLink: null,
    highlightEnhancer: null,
    verseOfTheDay: null,
    uiWired: false,
    view: "home"
  };

  const privatePayloadRequests = createPrivatePayloadRequestTracker();
  const readerFailureOperations = new WeakMap();
  const commentaryRefresh = createCommentaryRefreshController({
    refresh: () => revalidateOpenReading(state.currentEntry),
    isActive: (readingId) => state.view === "reading" && state.currentEntry &&
      state.currentEntry.readingId === readingId &&
      (!root.document || root.document.visibilityState !== "hidden"),
    onChange: renderCommentaryRefreshStatus
  });

  function startupNow() {
    return root.performance && typeof root.performance.now === "function"
      ? Math.max(0, Math.round(root.performance.now()))
      : null;
  }

  function startupMetricsRecord() {
    const existing = root.DBRStartupMetrics;
    if (existing && existing.schemaVersion === STARTUP_TIMING_SCHEMA &&
        existing.milestones && typeof existing.milestones === "object") return existing;
    const created = {schemaVersion: STARTUP_TIMING_SCHEMA, milestones: {}};
    root.DBRStartupMetrics = created;
    return created;
  }

  function markStartupMilestone(name) {
    if (!STARTUP_MILESTONE_ORDER.includes(name)) return;
    const record = startupMetricsRecord();
    if (Number.isFinite(record.milestones[name])) return;
    const elapsed = startupNow();
    if (elapsed !== null) record.milestones[name] = elapsed;
  }

  function startupTimingSnapshot(input) {
    const source = input && input.milestones ? input : startupMetricsRecord();
    const elapsedMs = {};
    STARTUP_MILESTONE_ORDER.forEach((name) => {
      const value = source.milestones && source.milestones[name];
      if (Number.isFinite(value) && value >= 0) elapsedMs[name] = Math.round(value);
    });
    const phaseDurationsMs = {};
    const phases = [
      ["shellToApplicationCode", "shellVisible", "applicationCodeLoaded"],
      ["shellToCachedCalendar", "shellVisible", "cachedCalendarVisible"],
      ["shellToCalendar", "shellVisible", "calendarVisible"],
      ["calendarToAuthorization", elapsedMs.cachedCalendarVisible === undefined ? "calendarVisible" : "cachedCalendarVisible", "authorizationConfirmed"],
      ["authorizationToCalendar", "authorizationConfirmed", "calendarVisible"],
      ["authorizationToFreshSync", "authorizationConfirmed", "freshDataSynchronized"],
      ["authorizationToScripture", "authorizationConfirmed", "scriptureVisible"]
    ];
    phases.forEach(([label, start, end]) => {
      if (Number.isFinite(elapsedMs[start]) && Number.isFinite(elapsedMs[end]) && elapsedMs[end] >= elapsedMs[start]) {
        phaseDurationsMs[label] = elapsedMs[end] - elapsedMs[start];
      }
    });
    return {
      schemaVersion: STARTUP_TIMING_SCHEMA,
      sessionOnly: true,
      elapsedMs,
      phaseDurationsMs
    };
  }

  markStartupMilestone("applicationCodeLoaded");

  function appError(message, code) {
    const error = new Error(message);
    error.code = code || "APP_ERROR";
    return error;
  }

  function element(id) {
    return root.document ? root.document.getElementById(id) : null;
  }

  function datePartsInTimeZone(dateInput, timeZone) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(date.getTime())) throw appError("Current date is invalid.", "INVALID_DATE");
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const values = {};
    parts.forEach((part) => {
      if (["year", "month", "day"].includes(part.type)) values[part.type] = Number(part.value);
    });
    if (!values.year || !values.month || !values.day) {
      throw appError("Could not calculate a calendar date in the configured timezone.", "INVALID_TIMEZONE");
    }
    return values;
  }

  function parseDateOnly(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
    if (!match) throw appError("Shared start date must use YYYY-MM-DD.", "INVALID_START_DATE");
    const parts = {year: Number(match[1]), month: Number(match[2]), day: Number(match[3])};
    const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    if (date.getUTCFullYear() !== parts.year || date.getUTCMonth() + 1 !== parts.month || date.getUTCDate() !== parts.day) {
      throw appError("Shared start date is not a real calendar date.", "INVALID_START_DATE");
    }
    return parts;
  }

  function civilDayNumber(parts) {
    return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
  }

  function dateOnlyForDay(startDate, zeroBasedOffset) {
    const start = parseDateOnly(startDate);
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + zeroBasedOffset));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }

  function dateOnlyFromParts(parts) {
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  }

  function calendarDateInTimeZone(dateInput, timeZone) {
    return dateOnlyFromParts(datePartsInTimeZone(dateInput, timeZone));
  }

  function validatePlan(plan) {
    if (plan && plan.schemaVersion === "compact-plan/v1") {
      plan = {...plan, schemaVersion: "plan/v1"};
    }
    if (!plan || !Array.isArray(plan.entries) || !plan.entries.length) {
      throw appError("The active reading plan is unavailable.", "INVALID_PLAN");
    }
    const ids = new Set();
    let expectedDay = 1;
    plan.entries.forEach((entry) => {
      if (!entry || entry.planVersion !== plan.planVersion || entry.dayIndex !== expectedDay || ids.has(entry.readingId)) {
        throw appError("The active reading plan has invalid order or duplicate IDs.", "INVALID_PLAN");
      }
      ids.add(entry.readingId);
      expectedDay += 1;
    });
    if (root.DBRServerCore && typeof root.DBRServerCore.validatePlanStructure === "function") {
      try {
        root.DBRServerCore.validatePlanStructure(plan);
      } catch (error) {
        throw appError(error && error.message || "The active reading plan is invalid.", "INVALID_PLAN");
      }
    }
    return plan;
  }

  function preparedReadingIdSet(bootstrap, plan) {
    const planIds = new Set(plan.entries.map((entry) => entry.readingId));
    // Older immutable backends did not expose this field. Treat their matching
    // plan as fully prepared for backward compatibility; the current backend
    // always provides an audited contiguous prefix.
    if (!Object.prototype.hasOwnProperty.call(bootstrap || {}, "preparedReadingIds")) {
      return planIds;
    }
    const ids = bootstrap && bootstrap.preparedReadingIds;
    if (!Array.isArray(ids) || !ids.length || ids.some((readingId) => typeof readingId !== "string" || !planIds.has(readingId))) {
      throw appError("The server did not provide valid prepared-reading membership.", "CONTENT_MISMATCH");
    }
    const prefix = plan.entries.slice(0, ids.length).map((entry) => entry.readingId);
    if (JSON.stringify(ids) !== JSON.stringify(prefix)) {
      throw appError("Prepared readings must be a contiguous prefix of the active plan.", "CONTENT_MISMATCH");
    }
    return new Set(ids);
  }

  function hasPreparedReading(entry) {
    return Boolean(entry && state.preparedReadingIds && state.preparedReadingIds.has(entry.readingId));
  }

  function entryPassages(entry) {
    if (Array.isArray(entry && entry.passages) && entry.passages.length) return entry.passages;
    return entry && entry.kind === "chapter" && entry.bookId && Number.isInteger(entry.chapter)
      ? [{bookId: entry.bookId, chapter: entry.chapter}]
      : [];
  }

  function bookNameForId(bookId) {
    return BOOK_NAMES[bookId] || String(bookId || "Book");
  }

  function libraryRangeLabel(passage) {
    const chapter = Number(passage && passage.chapter);
    if (!Number.isInteger(chapter) || chapter < 1) return "Unavailable chapter";
    if (Number.isInteger(passage.verseStart) && Number.isInteger(passage.verseEnd)) {
      return `Chapter ${chapter}:${passage.verseStart}–${passage.verseEnd}`;
    }
    return `Chapter ${chapter}`;
  }

  function preparedSetForCatalog(plan, preparedReadingIdsInput) {
    const planIds = new Set(plan.entries.map((entry) => entry.readingId));
    const ids = preparedReadingIdsInput instanceof Set
      ? [...preparedReadingIdsInput]
      : Array.isArray(preparedReadingIdsInput) ? preparedReadingIdsInput : [];
    if (ids.some((readingId) => typeof readingId !== "string" || !planIds.has(readingId))) {
      throw appError("Prepared library membership must name only active-plan readings.", "CONTENT_MISMATCH");
    }
    return new Set(ids);
  }

  // This catalog deliberately describes only resources already named by the authorized
  // active-plan bootstrap. It is not a permanent Drive index and it never invents a
  // canonical resource identifier beyond the occurrence that owns comments/highlights.
  function buildPreparedLibraryCatalog(planInput, preparedReadingIdsInput) {
    const plan = validatePlan(planInput);
    const prepared = preparedSetForCatalog(plan, preparedReadingIdsInput);
    const metrics = plan.bookMetrics && typeof plan.bookMetrics === "object" ? plan.bookMetrics : {};
    const booksById = new Map();
    const orderedBookIds = [];
    const ensureBook = (bookId) => {
      if (!bookId || booksById.has(bookId)) return booksById.get(bookId) || null;
      const metric = metrics[bookId];
      if (!metric || !Number.isInteger(metric.chapterCount) || metric.chapterCount < 1) return null;
      const book = {bookId, label: bookNameForId(bookId), chapterCount: metric.chapterCount, candidates: []};
      booksById.set(bookId, book);
      orderedBookIds.push(bookId);
      return book;
    };

    plan.entries.forEach((entry) => {
      ensureBook(entry.bookId);
      entryPassages(entry).forEach((passage) => ensureBook(passage.bookId));
    });

    plan.entries.forEach((entry) => {
      if (entry.kind === "book_intro") {
        const book = booksById.get(entry.bookId);
        if (book) book.candidates.push({
          key: `${entry.readingId}:overview`,
          readingId: entry.readingId,
          bookId: entry.bookId,
          kind: "overview",
          label: "Overview",
          prepared: prepared.has(entry.readingId),
          dayIndex: entry.dayIndex,
          passageIndex: null
        });
      }
      entryPassages(entry).forEach((passage, passageIndex) => {
        const book = booksById.get(passage.bookId);
        if (!book || passage.chapter > book.chapterCount) return;
        book.candidates.push({
          key: `${entry.readingId}:passage:${passageIndex}`,
          readingId: entry.readingId,
          bookId: passage.bookId,
          kind: "chapter",
          chapter: passage.chapter,
          passage: {...passage},
          passageIndex,
          label: libraryRangeLabel(passage),
          prepared: prepared.has(entry.readingId),
          dayIndex: entry.dayIndex
        });
      });
    });

    const books = orderedBookIds.map((bookId) => {
      const book = booksById.get(bookId);
      const resources = [];
      const overview = book.candidates.filter((candidate) => candidate.kind === "overview");
      if (overview.length) resources.push(...overview);
      else resources.push({
        key: `${bookId}:overview:unavailable`, bookId, kind: "overview", label: "Overview", prepared: false, unavailable: true
      });
      for (let chapter = 1; chapter <= book.chapterCount; chapter += 1) {
        const candidates = book.candidates.filter((candidate) => candidate.kind === "chapter" && candidate.chapter === chapter);
        if (candidates.length) resources.push(...candidates);
        else resources.push({
          key: `${bookId}:chapter:${chapter}:unavailable`, bookId, kind: "chapter", chapter,
          label: `Chapter ${chapter}`, prepared: false, unavailable: true
        });
      }
      const duplicateCounts = new Map();
      resources.forEach((resource) => duplicateCounts.set(resource.label, (duplicateCounts.get(resource.label) || 0) + 1));
      resources.forEach((resource) => {
        if (duplicateCounts.get(resource.label) > 1 && Number.isInteger(resource.dayIndex)) {
          resource.displayLabel = `${resource.label} · Day ${resource.dayIndex}`;
        } else resource.displayLabel = resource.label;
      });
      return {...book, resources, prepared: resources.some((resource) => resource.prepared)};
    });
    const bibleOrder = Object.keys(BOOK_NAMES);
    const preparedBooks = books.filter((book) => book.prepared).sort((a, b) =>
      bibleOrder.indexOf(a.bookId) - bibleOrder.indexOf(b.bookId));
    return {books: preparedBooks, preparedReadingIds: [...prepared]};
  }

  function catalogResourceByKey(catalog, resourceKey) {
    if (!catalog || !resourceKey) return null;
    for (const book of catalog.books || []) {
      const resource = (book.resources || []).find((candidate) => candidate.key === resourceKey);
      if (resource) return resource;
    }
    return null;
  }

  function calculateLibrarySchedule(planInput, config, nowInput, requestedReadingId, preparedReadingIdsInput) {
    const plan = validatePlan(planInput);
    const requested = plan.entries.find((entry) => entry.readingId === requestedReadingId);
    if (!requested) throw appError("The selected library resource is not in the active plan.", "INVALID_PLAN");
    const prepared = preparedSetForCatalog(plan, preparedReadingIdsInput);
    if (!prepared.has(requested.readingId)) {
      throw appError("That library study is not prepared.", "CONTENT_MISMATCH");
    }
    const schedule = calculateSchedule(plan, {...config, futureReadingsLocked: false, pastReadingsAvailable: true}, nowInput, requestedReadingId);
    return {...schedule, libraryMode: true};
  }

  function isActivatedLongTermOccurrence(entry) {
    return Boolean(entry && entry.planVersion === "celebration-y3q4-bridge-2026-v1" &&
      /^LTP-\d{4}-/.test(String(entry.readingId || "")) && entry.dayIndex > 39);
  }

  function occurrencePositionLabel(entry, planLength, mode) {
    if (mode === "selected") {
      return `Day ${isActivatedLongTermOccurrence(entry) ? entry.dayIndex - 39 : entry.dayIndex}`;
    }
    const generic = mode === "library"
      ? `day ${entry.dayIndex} of ${planLength}`
      : `Day ${entry.dayIndex} of ${planLength}`;
    if (entry.sourcePlanDay) {
      return mode === "library"
        ? `bridge day ${entry.dayIndex} of ${planLength}`
        : `Original plan day ${entry.sourcePlanDay} of 92 · Bridge day ${entry.dayIndex} of ${planLength}`;
    }
    if (!isActivatedLongTermOccurrence(entry)) return generic;
    const longTerm = `day ${entry.dayIndex - 39} of ${planLength - 39}`;
    return mode === "library" ? `long-term ${longTerm}` : `Four-stream plan · ${longTerm}`;
  }

  function libraryPositionLabel(entry, resource, planLength) {
    const resourceLabel = resource
      ? `${bookNameForId(resource.bookId)} · ${resource.displayLabel || resource.label}`
      : titleForEntry(entry);
    const occurrenceLabel = occurrencePositionLabel(entry, planLength, "library");
    return `Library · ${resourceLabel} · ${occurrenceLabel}`;
  }

  function calculateSchedule(planInput, config, nowInput, requestedReadingId, options) {
    const plan = validatePlan(planInput);
    const now = nowInput instanceof Date ? nowInput : new Date(nowInput === undefined ? Date.now() : nowInput);
    const today = datePartsInTimeZone(now, config.timezone);
    const effectiveStartDate = config.sharedStartDateMode === "testing_today"
      ? dateOnlyFromParts(today)
      : config.sharedStartDate;
    const start = parseDateOnly(effectiveStartDate);
    const calendarDayIndex = civilDayNumber(today) - civilDayNumber(start) + 1;
    const futureLookaheadDays = Number.isInteger(config.futureLookaheadDays)
      ? Math.max(0, config.futureLookaheadDays)
      : 0;
    const lastUnlockedDayIndex = calendarDayIndex + futureLookaheadDays;
    const entries = plan.entries;
    const calendarSelection = calendarDayIndex < 1
      ? entries[0]
      : calendarDayIndex > entries.length
        ? entries[entries.length - 1]
        : entries[calendarDayIndex - 1];
    const requested = entries.find((entry) => entry.readingId === requestedReadingId) || null;
    const testingOverride = Boolean(
      options && options.testingOverride && config.testingOverrideEnabled && requested &&
      Array.isArray(config.testingReadingIds) && config.testingReadingIds.includes(requested.readingId)
    );
    const requestedIsFuture = requested ? requested.dayIndex > calendarDayIndex : false;
    const requestedBeyondLookahead = requested ? requested.dayIndex > lastUnlockedDayIndex : false;
    const requestedIsPast = requested ? requested.dayIndex < calendarDayIndex : false;
    const requestedAccessible = Boolean(requested) && (
      testingOverride ||
      (!requestedBeyondLookahead || !config.futureReadingsLocked) &&
      (!requestedIsPast || config.pastReadingsAvailable)
    );
    const selectedEntry = requestedAccessible ? requested : calendarSelection;
    const selectedIndex = entries.indexOf(selectedEntry);
    const selectedIsFuture = selectedEntry.dayIndex > calendarDayIndex;
    const selectedIsPast = selectedEntry.dayIndex < calendarDayIndex;
    const locked = !testingOverride && selectedEntry.dayIndex > lastUnlockedDayIndex && Boolean(config.futureReadingsLocked);

    function navigationAccessible(candidate) {
      if (!candidate) return false;
      if (testingOverride || (config.testingOverrideEnabled && options && options.testingOverride)) return true;
      if (candidate.dayIndex > lastUnlockedDayIndex && config.futureReadingsLocked) return false;
      if (candidate.dayIndex < calendarDayIndex && !config.pastReadingsAvailable) return false;
      return true;
    }

    return {
      calendarDayIndex,
      effectiveStartDate,
      futureLookaheadDays,
      selectedEntry,
      selectedIsFuture,
      selectedIsPast,
      locked,
      usingTestingOverride: testingOverride,
      status: calendarDayIndex < 1 ? "before_start" : calendarDayIndex > entries.length ? "pilot_complete" : "active",
      readingDate: dateOnlyForDay(effectiveStartDate, selectedEntry.dayIndex - 1),
      previousEntry: navigationAccessible(entries[selectedIndex - 1]) ? entries[selectedIndex - 1] : null,
      nextEntry: navigationAccessible(entries[selectedIndex + 1]) ? entries[selectedIndex + 1] : null
    };
  }

  function priorityReadingEntries(planInput, scheduleInput, limitInput) {
    const entries = planInput && Array.isArray(planInput.entries) ? planInput.entries : [];
    const limit = Math.max(0, Math.min(HOT_READING_COUNT, Number.isInteger(limitInput) ? limitInput : HOT_READING_COUNT));
    if (!entries.length || !scheduleInput || scheduleInput.status === "pilot_complete" || !limit) return [];
    const calendarDayIndex = Number(scheduleInput.calendarDayIndex);
    const startIndex = Number.isInteger(calendarDayIndex) && calendarDayIndex > 0
      ? Math.min(entries.length, calendarDayIndex - 1)
      : 0;
    return entries.slice(startIndex, startIndex + limit);
  }

  function shortTitleForEntry(entry) {
    if (!entry) return "No reading";
    return titleForEntry(entry);
  }

  function buildMonthCalendar(planInput, config, nowInput, completedReadingIds, monthDateInput) {
    const plan = validatePlan(planInput);
    const now = nowInput instanceof Date ? nowInput : new Date(nowInput === undefined ? Date.now() : nowInput);
    const todayParts = datePartsInTimeZone(now, config.timezone);
    const todayDate = dateOnlyFromParts(todayParts);
    const requestedMonth = monthDateInput ? parseDateOnly(monthDateInput) : todayParts;
    const monthStart = `${requestedMonth.year}-${String(requestedMonth.month).padStart(2, "0")}-01`;
    const monthStartParts = parseDateOnly(monthStart);
    const monthStartWeekday = new Date(Date.UTC(monthStartParts.year, monthStartParts.month - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(monthStartParts.year, monthStartParts.month, 0)).getUTCDate();
    const cellCount = Math.ceil((monthStartWeekday + daysInMonth) / 7) * 7;
    const windowStart = dateOnlyForDay(monthStart, -monthStartWeekday);
    const effectiveStartDate = config.sharedStartDateMode === "testing_today" ? todayDate : config.sharedStartDate;
    const start = parseDateOnly(effectiveStartDate);
    const todayNumber = civilDayNumber(todayParts);
    const calendarDayIndex = todayNumber - civilDayNumber(start) + 1;
    const lookahead = Number.isInteger(config.futureLookaheadDays) ? Math.max(0, config.futureLookaheadDays) : 0;
    const lastUnlockedDayIndex = calendarDayIndex + lookahead;
    const completed = completedReadingIds instanceof Set
      ? completedReadingIds
      : new Set(Array.isArray(completedReadingIds) ? completedReadingIds : []);

    const days = Array.from({length: cellCount}, (_, offset) => {
      const date = dateOnlyForDay(windowStart, offset);
      const parts = parseDateOnly(date);
      const dayNumber = civilDayNumber(parts);
      const dayIndex = dayNumber - civilDayNumber(start) + 1;
      const entry = dayIndex >= 1 && dayIndex <= plan.entries.length ? plan.entries[dayIndex - 1] : null;
      const isPast = dayNumber < todayNumber;
      const isToday = dayNumber === todayNumber;
      const isFuture = dayNumber > todayNumber;
      const beyondLookahead = entry && entry.dayIndex > lastUnlockedDayIndex;
      const accessible = Boolean(entry) &&
        (!isPast || Boolean(config.pastReadingsAvailable)) &&
        (!beyondLookahead || !config.futureReadingsLocked);
      const complete = Boolean(entry && completed.has(entry.readingId));
      let status = "none";
      if (entry && !accessible) status = "locked";
      else if (complete) status = "complete";
      else if (entry && isToday) status = "today";
      else if (entry && isPast) status = "missed";
      else if (entry) status = "available";
      return {
        date,
        dayIndex,
        entry,
        shortTitle: shortTitleForEntry(entry),
        accessible,
        complete,
        isPast,
        isToday,
        isFuture,
        inCurrentMonth: parts.year === monthStartParts.year && parts.month === monthStartParts.month,
        status
      };
    });

    return {
      calendarDayIndex,
      effectiveStartDate,
      monthStart,
      todayDate,
      windowStart,
      windowEnd: days[days.length - 1].date,
      days,
      weeks: Array.from({length: cellCount / 7}, (_, index) => days.slice(index * 7, index * 7 + 7))
    };
  }

  function readingHasActiveComment(comments, outboxItems, authorId, readingId) {
    if (!authorId || !readingId) return false;
    const pending = compactOutbox(outboxItems || []).filter((item) => item.readingId === readingId);
    const pendingDeletes = new Set(pending.filter((item) => item.eventType === "delete").map((item) => item.commentId));
    const activeServerComment = (comments || []).some((comment) =>
      comment && comment.readingId === readingId && comment.authorId === authorId && !comment.deletedAt &&
      !pendingDeletes.has(comment.commentId)
    );
    const pendingCreate = pending.some((item) => item.eventType === "create");
    return activeServerComment || pendingCreate;
  }

  function titleForEntry(entry) {
    if (!entry) return "Reading unavailable";
    const bookName = BOOK_NAMES[entry.bookId] || entry.bookId;
    if (entry.kind === "book_intro") return `${bookName}: Book Introduction`;
    const passages = Array.isArray(entry.passages) && entry.passages.length
      ? entry.passages
      : [{bookId: entry.bookId, chapter: entry.chapter}];
    if (passages.length === 1 && Number.isInteger(passages[0].verseStart)) {
      const passage = passages[0];
      return entry.unitLabel || `${BOOK_NAMES[passage.bookId] || passage.bookId} ${passage.chapter}:${passage.verseStart}–${passage.verseEnd}`;
    }
    const sameBook = passages.every((passage) => passage.bookId === passages[0].bookId && !Number.isInteger(passage.verseStart));
    const sequential = passages.every((passage, index) => index === 0 || passage.chapter === passages[index - 1].chapter + 1);
    if (sameBook && sequential) {
      const first = passages[0].chapter;
      const last = passages[passages.length - 1].chapter;
      return `${BOOK_NAMES[passages[0].bookId] || passages[0].bookId} ${first}${last === first ? "" : `–${last}`}`;
    }
    return passages.map((passage) => `${BOOK_NAMES[passage.bookId] || passage.bookId} ${passage.chapter}`).join("; ");
  }

  function formatReadingDate(dateOnly) {
    const parts = parseDateOnly(dateOnly);
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric"
    }).format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)));
  }

  function createRequestId(prefix) {
    const random = root.crypto && typeof root.crypto.randomUUID === "function"
      ? root.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
    return `${prefix || "request"}:${random}`;
  }

  function readerCodeLooksReady(value) {
    const normalized = String(value || "").trim();
    return normalized.length >= 12 && normalized.length <= 128 && !/[\u0000-\u001F\u007F]/.test(normalized);
  }

  async function requestPersistentStorage() {
    try {
      if (!root.navigator || !root.navigator.storage || typeof root.navigator.storage.persist !== "function") return null;
      if (typeof root.navigator.storage.persisted === "function" && await root.navigator.storage.persisted()) return true;
      return Boolean(await root.navigator.storage.persist());
    } catch {
      return null;
    }
  }

  function compactOutbox(items) {
    const ordered = (Array.isArray(items) ? items : []).slice().sort((a, b) =>
      String(a.queuedAt || "").localeCompare(String(b.queuedAt || ""))
    );
    const result = [];
    const pendingCreateByTempId = new Map();
    ordered.forEach((item) => {
      if (item.eventType === "create" && item.localTempId) {
        pendingCreateByTempId.set(item.localTempId, item);
        result.push(item);
        return;
      }
      if (item.localTempId && pendingCreateByTempId.has(item.localTempId)) {
        const create = pendingCreateByTempId.get(item.localTempId);
        if (item.eventType === "edit") create.body = item.body;
        if (item.eventType === "delete") {
          const index = result.indexOf(create);
          if (index >= 0) result.splice(index, 1);
          pendingCreateByTempId.delete(item.localTempId);
        }
        return;
      }
      result.push(item);
    });
    return result;
  }

  function splitNumberedVerses(passageText) {
    const text = String(passageText || "");
    const marker = /\[(\d+)\]\s*/g;
    const matches = Array.from(text.matchAll(marker));
    if (!matches.length) return [];
    return matches.map((match, index) => ({
      verse: Number(match[1]),
      text: text.slice(match.index + match[0].length, matches[index + 1] ? matches[index + 1].index : text.length).trim()
    })).filter((record, index, records) =>
      Number.isInteger(record.verse) && record.verse > 0 && record.text &&
      records.findIndex((candidate) => candidate.verse === record.verse) === index
    );
  }

  function verseBelongsToPassage(passage, verse) {
    if (!passage || !Number.isInteger(verse) || verse < 1 || !Number.isInteger(passage.verseCount)) return false;
    const start = Number.isInteger(passage.verseStart) ? passage.verseStart : 1;
    const end = Number.isInteger(passage.verseEnd) ? passage.verseEnd : passage.verseCount;
    return end >= start && passage.verseCount === end - start + 1 && verse >= start && verse <= end;
  }

  function safeExternalUrl(value) {
    try {
      const url = new URL(String(value || ""));
      return ["https:", "http:"].includes(url.protocol) ? url.toString() : null;
    } catch {
      return null;
    }
  }

  function safeVersionedAppUrl(value, buildId) {
    try {
      const url = new URL(String(value || ""));
      if (url.protocol !== "https:" || url.hostname !== "script.google.com" ||
          !/^\/macros\/s\/[A-Za-z0-9_-]+\/(?:exec|dev)$/.test(url.pathname) ||
          !/^[a-f0-9]{16}$/.test(String(buildId || ""))) return null;
      url.searchParams.set("appBuild", buildId);
      return url.toString();
    } catch {
      return null;
    }
  }

  function configureBuildUpdate(bootstrap) {
    const panel = element("updatePanel");
    if (!panel) return;
    const serverBuildId = String(bootstrap && bootstrap.appBuildId || "");
    const updateUrl = safeVersionedAppUrl(bootstrap && bootstrap.appUrl, serverBuildId);
    // A Pages-delivered client receives its current release from the validated
    // code-only manifest. The Apps Script build ID then describes backend code,
    // not whether this independently versioned frontend is stale.
    const stale = CLIENT_DELIVERY_MODE !== "pages-assets" &&
      state.adapter.kind === "apps-script" && serverBuildId && serverBuildId !== CLIENT_BUILD_ID;
    panel.hidden = !(stale && updateUrl);
    if (stale && updateUrl) {
      element("updateLink").href = updateUrl;
    }
  }

  function createMemoryStore() {
    const stores = new Map(Object.keys(STORE_DEFINITIONS).map((name) => [name, new Map()]));
    return {
      async get(storeName, key) { return stores.get(storeName).get(key) || null; },
      async getAll(storeName) { return Array.from(stores.get(storeName).values()); },
      async put(storeName, value) {
        const key = value[STORE_DEFINITIONS[storeName]];
        stores.get(storeName).set(key, value);
        return value;
      },
      async delete(storeName, key) { stores.get(storeName).delete(key); },
      async clear(storeName) { stores.get(storeName).clear(); },
      async clearAll() { stores.forEach((store) => store.clear()); },
      mode: "memory"
    };
  }

  function createBrowserStore(openTimeoutOverride) {
    if (!root.indexedDB) return Promise.resolve(createMemoryStore());
    return new Promise((resolve) => {
      const memory = createMemoryStore();
      const openTimeoutMs = Number.isInteger(openTimeoutOverride) && openTimeoutOverride > 0
        ? openTimeoutOverride
        : 2000;
      let settled = false;
      let openTimer = null;
      const finish = (store) => {
        if (settled) return false;
        settled = true;
        if (openTimer !== null) root.clearTimeout(openTimer);
        resolve(store);
        return true;
      };
      let request;
      try {
        request = root.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (_) {
        finish(memory);
        return;
      }
      openTimer = root.setTimeout(() => finish(memory), openTimeoutMs);
      request.onupgradeneeded = () => {
        const db = request.result;
        Object.entries(STORE_DEFINITIONS).forEach(([name, keyPath]) => {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, {keyPath});
        });
      };
      request.onerror = () => finish(memory);
      request.onblocked = () => finish(memory);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        if (settled) {
          db.close();
          return;
        }
        let degraded = false;
        function transaction(storeName, mode, operation) {
          return new Promise((resolveTransaction, rejectTransaction) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            let transactionSettled = false;
            const transactionTimer = root.setTimeout(() => {
              if (transactionSettled) return;
              transactionSettled = true;
              try { tx.abort(); } catch (_) {}
              rejectTransaction(new Error("IndexedDB transaction timed out."));
            }, 2500);
            const complete = (callback, value) => {
              if (transactionSettled) return;
              transactionSettled = true;
              root.clearTimeout(transactionTimer);
              callback(value);
            };
            let value;
            try {
              value = operation(store);
            } catch (error) {
              complete(rejectTransaction, error);
              return;
            }
            tx.oncomplete = () => complete(resolveTransaction, value && value.result !== undefined ? value.result : value);
            tx.onerror = () => complete(rejectTransaction, tx.error || new Error("IndexedDB transaction failed."));
            tx.onabort = () => complete(rejectTransaction, tx.error || new Error("IndexedDB transaction aborted."));
          });
        }
        async function resilient(databaseOperation, memoryOperation) {
          if (degraded) return memoryOperation();
          try {
            return await databaseOperation();
          } catch (_) {
            degraded = true;
            try { db.close(); } catch (_) {}
            return memoryOperation();
          }
        }
        finish({
          async get(storeName, key) {
            return resilient(async () => {
              const value = await transaction(storeName, "readonly", (store) => store.get(key));
              if (value) await memory.put(storeName, value);
              return value || null;
            }, () => memory.get(storeName, key));
          },
          async getAll(storeName) {
            return resilient(async () => {
              const values = await transaction(storeName, "readonly", (store) => store.getAll());
              for (const value of values || []) await memory.put(storeName, value);
              return values || [];
            }, () => memory.getAll(storeName));
          },
          async put(storeName, value) {
            await memory.put(storeName, value);
            await resilient(() => transaction(storeName, "readwrite", (store) => store.put(value)), () => value);
            return value;
          },
          async delete(storeName, key) {
            await memory.delete(storeName, key);
            return resilient(() => transaction(storeName, "readwrite", (store) => store.delete(key)), () => undefined);
          },
          async clear(storeName) {
            await memory.clear(storeName);
            return resilient(() => transaction(storeName, "readwrite", (store) => store.clear()), () => undefined);
          },
          async clearAll() {
            await memory.clearAll();
            return resilient(async () => {
              for (const storeName of Object.keys(STORE_DEFINITIONS)) {
                await transaction(storeName, "readwrite", (store) => store.clear());
              }
            }, () => undefined);
          },
          mode: "indexeddb"
        });
      };
    });
  }

  /* DBR_LOCAL_ADAPTER_START */
  function privateDraftMode() {
    try {
      return new URLSearchParams(root.location && root.location.search || "").get("privateDraft") === "1";
    } catch {
      return false;
    }
  }

  function mhcPilotMode() {
    try {
      return new URLSearchParams(root.location && root.location.search || "").get("mhcPilot") === "1";
    } catch {
      return false;
    }
  }

  async function fetchJson(path) {
    const response = await root.fetch(path, {cache: "no-store", credentials: "same-origin"});
    if (!response.ok) throw appError("Local pilot fixture could not be loaded.", "FIXTURE_UNAVAILABLE");
    return response.json();
  }

  function localAdapter(store) {
    const core = root.DBRServerCore;
    const highlightEvents = [];
    return {
      kind: "mock",
      cacheContext: mhcPilotMode() ? "mock-mhc-pilot" : privateDraftMode() ? "mock-private-draft" : "mock-fixture",
      async getBootstrapData() {
        const configPath = mhcPilotMode() ? "/__mhc/config.json" : "../../fixtures/pilot-content/app-config.json";
        const planPath = mhcPilotMode()
          ? "/__mhc/plan.json"
          : "../../config/active-calendar/celebration-bridge-long-term-active.json";
        const registryPath = mhcPilotMode()
          ? "/__mhc/registry.json"
          : privateDraftMode()
            ? "/__private/registry.json"
            : "../../fixtures/pilot-content/source-registry.json";
        const [config, plan, policySet, registry] = await Promise.all([
          fetchJson(configPath),
          fetchJson(planPath),
          fetchJson("../../config/provider-policies.example.json"),
          fetchJson(registryPath)
        ]);
        return {
          mode: "mock",
          appBuildId: CLIENT_BUILD_ID,
          appUrl: null,
          config,
          plan,
          providerPolicy: policySet.policies[0],
          session: {authorId: "dustin", displayName: "Dustin"},
          participants: [
            {authorId: "dustin", displayName: "Dustin"},
            {authorId: "shane", displayName: "Shane"}
          ],
          preparedReadingIds: plan.entries.map((entry) => entry.readingId),
          sources: registry.sources
        };
      },
      async getReadingPayload(readingId) {
        const entry = state.plan.entries.find((candidate) => candidate.readingId === readingId);
        if (!entry) throw appError("Unknown bridge reading.", "READING_NOT_FOUND");
        if (mhcPilotMode()) return fetchJson(`/__mhc/reading/${readingId}.json`);
        if (privateDraftMode()) return fetchJson(`/__private/reading/${readingId}.json`);
        const template = await fetchJson("../../fixtures/pilot-content/bridge-placeholder.commentary.json");
        const firstPassage = entry.passages[0];
        const commentary = {
          ...template,
          commentaryVersion: `${readingId}-placeholder-v1`,
          readingId,
          verseOfTheDay: {bookId: firstPassage.bookId, chapter: firstPassage.chapter, verse: 1}
        };
        return {commentary, sources: []};
      },
      async getReadingPayloads(readingIds) {
        const payloads = {};
        for (const readingId of readingIds) payloads[readingId] = await this.getReadingPayload(readingId);
        return {planVersion: state.plan.planVersion, payloads};
      },
      async getScripture(readingId, requestedPassageIndex) {
        const entry = state.plan.entries.find((candidate) => candidate.readingId === readingId);
        if (!entry || entry.kind !== "chapter") return {available: false, code: "NOT_A_CHAPTER"};
        const selection = scriptureRequestSelection(
          entry,
          state.plan.bookMetrics,
          state.policy,
          requestedPassageIndex
        );
        const {partitioned, displaySegments, passageIndex, requestedPassages} = selection;
        // A library resource can explicitly select one constituent chapter from
        // an otherwise policy-compliant grouped occurrence.  That selection is
        // independent of whether the ordinary daily view needs chapter tabs.
        return {
          available: true,
          isMock: true,
          translation: "MOCK",
          readingId,
          canonical: requestedPassages.map(esvReferenceForPassage).join("; "),
          notice: "FABRICATED DEVELOPMENT TEXT — not ESV and not a Bible translation.",
          passages: requestedPassages.map((passage) => ({
            bookId: passage.bookId,
            chapter: passage.chapter,
            verseStart: Number.isInteger(passage.verseStart) ? passage.verseStart : 1,
            verseEnd: Number.isInteger(passage.verseEnd) ? passage.verseEnd : passage.verseCount,
            canonical: `${BOOK_NAMES[passage.bookId] || passage.bookId} ${passage.chapter}`,
            verses: Array.from({length: passage.verseCount}, (_, index) =>
              `Fabricated mock verse ${(Number.isInteger(passage.verseStart) ? passage.verseStart : 1) + index} for local layout testing in chapter ${passage.chapter}; no licensed Scripture is stored here.`
            )
          })),
          esvUrl: esvUrlForPassages(requestedPassages),
          readingEsvUrl: esvUrlForPassages(entry.passages),
          partitioned,
          passageIndex,
          passageCount: partitioned ? displaySegments.length : entry.passages.length,
          passageOptions: partitioned ? displaySegments.map((passage, index) => ({
            index,
            bookId: passage.bookId,
            chapter: passage.chapter,
            canonical: esvReferenceForPassage(passage),
            esvUrl: esvUrlForPassages([passage])
          })) : [],
          cacheAllowed: false
        };
      },
      async listComments(readingId) {
        const events = await store.getAll("commentEvents");
        return core.materializeCommentEvents(events.filter((event) => event.readingId === readingId));
      },
      async listCommentActivity(readingIds) {
        const events = await store.getAll("commentEvents");
        const activity = core.participantCommentActivity(events, {
          participants: state.calendarParticipants,
          planVersion: state.plan.planVersion,
          readingIds
        });
        return {
          planVersion: state.plan.planVersion,
          ...activity,
          completedReadingIds: activity.completedByReadingId
            ? readingIds.filter((readingId) => activity.completedByReadingId[readingId].includes(state.session.authorId))
            : []
        };
      },
      async submitCommentEvent(payload) {
        const events = await store.getAll("commentEvents");
        const result = core.applyCommentEvent({
          payload,
          plan: state.plan,
          identity: state.session,
          existingEvents: events,
          now: new Date().toISOString(),
          idFactory: (kind) => createRequestId(kind)
        });
        if (!result.idempotent) await store.put("commentEvents", result.event);
        await store.put("commentSnapshot", result.event);
        return result;
      },
      async listHighlights(readingId) {
        return core.materializeHighlightEvents(highlightEvents.filter((event) => event.readingId === readingId));
      },
      async submitHighlightEvent(payload) {
        const result = core.applyHighlightEvent({
          payload,
          plan: state.plan,
          identity: state.session,
          existingEvents: highlightEvents,
          now: new Date().toISOString(),
          idFactory: (kind) => createRequestId(kind)
        });
        if (!result.idempotent) highlightEvents.push(result.event);
        return result;
      },
      async forgetReaderEnrollment() {
        return {forgotten: true};
      }
    };
  }
  /* DBR_LOCAL_ADAPTER_END */

  function appsScriptRpc(method, ...args) {
    return new Promise((resolve, reject) => {
      if (!root.google || !root.google.script || !root.google.script.run) {
        reject(appError("Authenticated Apps Script bridge is unavailable.", "BRIDGE_UNAVAILABLE"));
        return;
      }
      let settled = false;
      const timeout = root.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(appError("The server did not respond in time.", "SERVER_TIMEOUT"));
      }, 50000);
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        root.clearTimeout(timeout);
        callback(value);
      };
      const runner = root.google.script.run
        .withSuccessHandler((response) => finish(resolve, response))
        .withFailureHandler((failure) => finish(
          reject,
          appError(failure && failure.message ? failure.message : "Server request failed.", failure && failure.code || "SERVER_ERROR")
        ));
      try {
        runner[method](...args);
      } catch (error) {
        finish(reject, appError(error && error.message ? error.message : "Server request failed.", "SERVER_ERROR"));
      }
    });
  }

  function unwrapRpc(response) {
    if (!response || response.ok !== true) {
      const details = response && response.error ? response.error : {};
      throw appError(details.message || "Server request failed.", details.code || "SERVER_UNAVAILABLE");
    }
    return response.data;
  }

  function productionAdapter() {
    return {
      kind: "apps-script",
      cacheContext: "apps-script",
      getBootstrapData: () => appsScriptRpc("getBootstrapData", state.readerCode).then(unwrapRpc),
      confirmReaderAccess: () => appsScriptRpc("confirmReaderAccess", state.readerCode).then(unwrapRpc),
      getReadingPayload: (readingId) => appsScriptRpc("getReadingPayload", state.readerCode, readingId).then(unwrapRpc),
      getReadingPayloads: (readingIds) => appsScriptRpc("getReadingPayloads", state.readerCode, readingIds).then(unwrapRpc),
      getScripture: (readingId, passageIndex) => appsScriptRpc(
        "getScripture",
        state.readerCode,
        Number.isInteger(passageIndex) ? {readingId, passageIndex} : readingId
      ).then(unwrapRpc),
      listComments: (readingId) => appsScriptRpc("listComments", state.readerCode, readingId).then(unwrapRpc),
      listCommentActivity: (readingIds) => appsScriptRpc("listCommentActivity", state.readerCode, readingIds).then(unwrapRpc),
      submitCommentEvent: (payload) => appsScriptRpc("submitCommentEvent", state.readerCode, payload).then(unwrapRpc),
      listHighlights: (readingId) => appsScriptRpc("listHighlights", state.readerCode, readingId).then(unwrapRpc),
      submitHighlightEvent: (payload) => appsScriptRpc("submitHighlightEvent", state.readerCode, payload).then(unwrapRpc),
      forgetReaderEnrollment: () => appsScriptRpc("forgetReaderEnrollment", state.readerCode).then(unwrapRpc)
    };
  }

  function setBanner(message, kind) {
    setReaderStatus("reader", kind === "error" ? "" : message);
    const banner = element("stateBanner");
    if (!banner) return;
    banner.hidden = !message || kind !== "error";
    banner.textContent = banner.hidden ? "" : message;
    banner.dataset.state = kind || "info";
  }

  let readerStatus;

  function installReaderStatus() {
    if (readerStatus || !root.document) return;
    const header = root.document.querySelector(".header-status");
    if (!header) return;
    const host = root.document.createElement("div");
    host.id = "readerStatus";
    const live = root.document.createElement("div");
    live.className = "visually-hidden";
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    const button = root.document.createElement("button");
    button.id = "readerStatusButton";
    button.type = "button";
    button.hidden = true;
    button.setAttribute("aria-controls", "readerStatusPopover");
    button.setAttribute("aria-expanded", "false");
    const glyph = root.document.createElement("span");
    glyph.setAttribute("aria-hidden", "true");
    button.appendChild(glyph);
    const list = root.document.createElement("div");
    list.id = "readerStatusPopover";
    list.className = "reader-status-messages";
    list.setAttribute("role", "region");
    list.setAttribute("aria-label", "Reader notices");
    list.hidden = true;
    host.append(live, button, list);
    header.appendChild(host);

    const setOpen = (open) => {
      list.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    };
    button.addEventListener("click", () => setOpen(list.hidden));
    root.document.addEventListener("pointerdown", (event) => {
      if (!list.hidden && !host.contains(event.target)) setOpen(false);
    });
    root.document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || list.hidden) return;
      setOpen(false);
      button.focus();
    });

    const entries = new Map();
    const render = () => {
      const active = [...entries.values()].filter((entry) => !entry.node.hidden);
      const announcement = [...new Set(active.map((entry) => entry.title))].join(". ");
      button.hidden = !active.length;
      if (button.hidden) setOpen(false);
      button.setAttribute("aria-label", announcement || "Reader status");
      const warning = active.some((entry) => !entry.update);
      glyph.textContent = warning ? "⚠︎" : "↻";
      host.dataset.state = active.some((entry) => entry.urgent) ? "critical" : warning ? "warning" : "update";
      if (live.textContent !== announcement) live.textContent = announcement;
    };
    readerStatus = {entries, list, render};
    // Move the existing update controls together with their listeners. Older
    // installed shells also toggle these panels using their hidden attribute.
    for (const id of ["updatePanel", "pwaUpdatePanel"]) {
      const panel = element(id);
      if (!panel) continue;
      list.appendChild(panel);
      entries.set(id, {node: panel, title: "Reader update available", update: true});
      new root.MutationObserver(render).observe(panel, {attributes: true, attributeFilter: ["hidden"]});
    }
    render();
  }

  function setReaderStatus(key, message, {title = message, urgent = false, action, href, actionLabel} = {}) {
    if (!message && !readerStatus) return;
    installReaderStatus();
    if (!readerStatus) return;
    let entry = readerStatus.entries.get(key);
    if (!entry && !message) return;
    if (!entry) {
      const node = root.document.createElement("section");
      node.dataset.statusKey = key;
      const copy = root.document.createElement("p");
      node.appendChild(copy);
      readerStatus.list.appendChild(node);
      entry = {node, copy};
      readerStatus.entries.set(key, entry);
    }
    entry.title = title;
    entry.urgent = urgent;
    entry.node.hidden = !message;
    if (entry.copy.textContent !== message) entry.copy.textContent = message;
    if (actionLabel && !entry.control) {
      const control = root.document.createElement(href ? "a" : "button");
      control.textContent = actionLabel;
      if (href) {
        control.target = "_blank";
        control.rel = "noopener noreferrer";
      } else {
        control.type = "button";
        control.addEventListener("click", action);
      }
      entry.node.appendChild(control);
      entry.control = control;
    }
    if (entry.control) {
      entry.control.hidden = !actionLabel;
      if (href) entry.control.href = href;
    }
    readerStatus.render();
  }

  function replaceWithText(container, text, tagName) {
    container.replaceChildren();
    const node = root.document.createElement(tagName || "p");
    node.textContent = text;
    container.appendChild(node);
  }

  function appendInlineCitedText(container, markdown, citationIndex) {
    const text = String(markdown || "");
    if (!citationIndex) {
      container.textContent = withoutInlineCitations(text);
      return 0;
    }
    const pattern = /\{\{cite:([A-Za-z0-9_.:-]+(?:\s*,\s*[A-Za-z0-9_.:-]+)*)\}\}/g;
    let cursor = 0;
    let match;
    let markerCount = 0;
    while ((match = pattern.exec(text))) {
      container.appendChild(root.document.createTextNode(text.slice(cursor, match.index)));
      const citations = createNumberedCitations(
        match[1].split(",").map((sourceId) => sourceId.trim()),
        citationIndex
      );
      if (citations) container.appendChild(citations);
      cursor = pattern.lastIndex;
      markerCount += 1;
    }
    container.appendChild(root.document.createTextNode(text.slice(cursor)));
    return markerCount;
  }

  function renderSafeMarkdown(markdown, container, citationIndex) {
    container.replaceChildren();
    const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
    let list = null;
    let listType = null;
    let paragraph = [];

    function flushParagraph() {
      if (!paragraph.length) return;
      const node = root.document.createElement("p");
      appendInlineCitedText(node, paragraph.join(" "), citationIndex);
      container.appendChild(node);
      paragraph = [];
    }

    function flushList() {
      list = null;
      listType = null;
    }

    lines.forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        flushParagraph();
        flushList();
        return;
      }
      const heading = /^(#{3,4})\s+(.+)$/.exec(trimmed);
      if (heading) {
        flushParagraph();
        flushList();
        const level = heading[1].length === 3 ? "h3" : "h4";
        const node = root.document.createElement(level);
        appendInlineCitedText(node, heading[2], citationIndex);
        container.appendChild(node);
        return;
      }
      const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
      const numbered = /^\d+[.)]\s+(.+)$/.exec(trimmed);
      if (bullet || numbered) {
        flushParagraph();
        const nextListType = numbered ? "ol" : "ul";
        if (!list || listType !== nextListType) {
          list = root.document.createElement(nextListType);
          listType = nextListType;
          container.appendChild(list);
        }
        const item = root.document.createElement("li");
        appendInlineCitedText(item, (bullet || numbered)[1], citationIndex);
        list.appendChild(item);
        return;
      }
      flushList();
      paragraph.push(trimmed);
    });
    flushParagraph();
  }

  function renderSourceCitations(sourceIds, sources, container) {
    container.replaceChildren();
    const byId = new Map((sources || []).map((source) => [source.sourceId, source]));
    const selected = (sourceIds || []).map((sourceId) => byId.get(sourceId)).filter(Boolean);
    container.hidden = selected.length === 0;
    if (!selected.length) return;
    const label = root.document.createElement("span");
    label.textContent = selected.length === 1 ? "Source:" : "Sources:";
    container.appendChild(label);
    selected.forEach((source) => {
      const url = safeExternalUrl(source.urlOrCitation);
      if (url) {
        const link = root.document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = source.title;
        container.appendChild(link);
      } else {
        const citation = root.document.createElement("span");
        citation.textContent = [source.title, source.authorOrOrganization].filter(Boolean).join(" — ");
        container.appendChild(citation);
      }
    });
  }

  function normalizedCommentarySummary(commentary) {
    if (commentary.commentarySummary && Array.isArray(commentary.commentarySummary.paragraphs)) {
      return commentary.commentarySummary;
    }
    const legacyInsights = Array.isArray(commentary.keyInsights) ? commentary.keyInsights : [];
    return {
      paragraphs: legacyInsights.map((insight) => ({
        markdown: [insight.title, insight.markdown].filter(Boolean).join(". "),
        sourceIds: insight.sourceIds || []
      }))
    };
  }

  function buildPageCitationIndex(summary, practicalTakeaway, comprehensive, sources) {
    const sourceById = new Map((sources || []).map((source) => [source.sourceId, source]));
    const orderedIds = [];
    const numberById = new Map();
    const units = [
      ...((summary && summary.paragraphs) || []),
      practicalTakeaway || {sourceIds: []},
      comprehensive || {sourceIds: []}
    ];
    units.forEach((unit) => {
      const sourceIds = [
        ...inlineCitationIds(unit.markdown),
        ...(unit.sourceIds || [])
      ];
      sourceIds.forEach((sourceId) => {
        if (!sourceById.has(sourceId) || numberById.has(sourceId)) return;
        orderedIds.push(sourceId);
        numberById.set(sourceId, orderedIds.length);
      });
    });
    return {numberById, orderedIds, sourceById};
  }

  function citationTargetIndex(index, disclosureId, noteIdPrefix) {
    return {...index, disclosureId, noteIdPrefix};
  }

  function inlineCitationIds(markdown) {
    const ids = [];
    const pattern = /\{\{cite:([A-Za-z0-9_.:-]+(?:\s*,\s*[A-Za-z0-9_.:-]+)*)\}\}/g;
    let match;
    while ((match = pattern.exec(String(markdown || "")))) {
      match[1].split(",").map((sourceId) => sourceId.trim()).forEach((sourceId) => ids.push(sourceId));
    }
    return ids;
  }

  function withoutInlineCitations(markdown) {
    return String(markdown || "").replace(
      /\{\{cite:[A-Za-z0-9_.:-]+(?:\s*,\s*[A-Za-z0-9_.:-]+)*\}\}/g,
      ""
    );
  }

  function createNumberedCitations(sourceIds, citationIndex) {
    const numbers = [...new Set((sourceIds || [])
      .map((sourceId) => citationIndex.numberById.get(sourceId))
      .filter(Number.isInteger))].sort((left, right) => left - right);
    if (!numbers.length) return null;
    const citations = root.document.createElement("sup");
    citations.className = "numeric-citations";
    citations.setAttribute("aria-label", `Sources ${numbers.join(", ")}`);
    numbers.forEach((number, index) => {
      if (index) citations.appendChild(root.document.createTextNode(","));
      const link = root.document.createElement("a");
      link.href = `#${citationIndex.noteIdPrefix}-${number}`;
      link.textContent = String(number);
      link.setAttribute("aria-label", `Source ${number}`);
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const disclosure = element(citationIndex.disclosureId);
        disclosure.open = true;
        const note = element(`${citationIndex.noteIdPrefix}-${number}`);
        if (note) {
          note.scrollIntoView({block: "center"});
          note.focus({preventScroll: true});
        }
      });
      citations.appendChild(link);
    });
    return citations;
  }

  function renderNumberedSourceNotes(citationIndex, options) {
    const disclosure = element(options.disclosureId);
    const list = element(options.listId);
    list.replaceChildren();
    disclosure.open = false;
    disclosure.hidden = citationIndex.orderedIds.length === 0;
    element(options.summaryId).textContent = citationIndex.orderedIds.length
      ? `${citationIndex.orderedIds.length} ${options.populatedLabel}`
      : options.emptyLabel;
    citationIndex.orderedIds.forEach((sourceId, index) => {
      const source = citationIndex.sourceById.get(sourceId);
      const item = root.document.createElement("li");
      const number = index + 1;
      item.id = `${options.noteIdPrefix}-${number}`;
      item.tabIndex = -1;
      const author = root.document.createElement("span");
      author.className = "main-source-author";
      author.textContent = source.authorOrOrganization ? `${source.authorOrOrganization}. ` : "";
      item.appendChild(author);
      const url = safeExternalUrl(source.urlOrCitation);
      if (url) {
        const link = root.document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = source.title;
        item.appendChild(link);
      } else {
        const title = root.document.createElement("span");
        title.textContent = source.title;
        item.appendChild(title);
      }
      const details = [source.edition, source.publicationDate].filter(Boolean).join(" · ");
      if (details) item.appendChild(root.document.createTextNode(` (${details})`));
      list.appendChild(item);
    });
  }

  function renderMainSourceNotes(citationIndex) {
    renderNumberedSourceNotes(citationIndex, {
      disclosureId: "mainSourceDisclosure",
      listId: "mainSourceNotes",
      summaryId: "mainSourceSummary",
      noteIdPrefix: "main-source-note",
      populatedLabel: "sources informing the daily synthesis",
      emptyLabel: "Sources informing the daily synthesis"
    });
  }

  function renderDeepSourceNotes(citationIndex) {
    renderNumberedSourceNotes(citationIndex, {
      disclosureId: "deepSourceDisclosure",
      listId: "deepSourceNotes",
      summaryId: "deepSourceSummary",
      noteIdPrefix: "deep-source-note",
      populatedLabel: "numbered sources used on this page",
      emptyLabel: "Sources used on this page"
    });
  }

  function renderHistoricalContextSourceNotes(citationIndex) {
    renderNumberedSourceNotes(citationIndex, {
      disclosureId: "historicalContextSourceDisclosure",
      listId: "historicalContextSourceNotes",
      summaryId: "historicalContextSourceSummary",
      noteIdPrefix: "historical-context-source-note",
      populatedLabel: "numbered sources used in this context",
      emptyLabel: "Sources used in this context"
    });
  }

  function renderCommentarySummary(summary) {
    const container = element("commentarySummary");
    container.replaceChildren();
    const paragraphs = summary && Array.isArray(summary.paragraphs) ? summary.paragraphs : [];
    if (!paragraphs.length) {
      replaceWithText(container, "Commentary research is still being prepared for this reading.");
      return;
    }
    paragraphs.forEach((paragraph) => {
      const node = root.document.createElement("p");
      node.textContent = withoutInlineCitations(paragraph.markdown);
      container.appendChild(node);
    });
  }

  function normalizedComprehensiveSynthesis(commentary, isBookIntroduction) {
    if (commentary.comprehensiveSynthesis && commentary.comprehensiveSynthesis.markdown) {
      return commentary.comprehensiveSynthesis;
    }
    const sections = (commentary.sections || []).filter((section) =>
      !(isBookIntroduction && section.sectionId === "brief-overview")
    );
    return {
      markdown: sections.map((section) => `### ${section.title}\n\n${section.markdown}`).join("\n\n"),
      sourceIds: Array.from(new Set(sections.flatMap((section) => section.sourceIds || [])))
    };
  }

  function splitComprehensiveSections(markdown) {
    const sections = [];
    let title = "";
    let lines = [];
    function flush() {
      const body = lines.join("\n").trim();
      if (body) sections.push({title: title || "Overview", markdown: body});
      lines = [];
    }
    String(markdown || "").replace(/\r\n?/g, "\n").split("\n").forEach((line) => {
      const heading = /^###\s+(.+)$/.exec(line.trim());
      if (heading) {
        flush();
        title = heading[1].trim();
      } else if (!/^##\s+/.test(line.trim())) {
        lines.push(line);
      }
    });
    flush();
    return sections;
  }

  function isHistoricalContextHeading(title) {
    return String(title || "").trim() === "Archaeological and historical context";
  }

  function isExpandedHistoricalContextHeading(title) {
    return String(title || "").trim() === "Archaeological and historical context — expanded study";
  }

  function markdownFromComprehensiveSections(sections) {
    return (sections || []).map((section) => section.title === "Overview"
      ? section.markdown
      : `### ${section.title}\n\n${section.markdown}`).join("\n\n");
  }

  function partitionComprehensiveSynthesis(comprehensive) {
    const safeComprehensive = comprehensive || {markdown: "", sourceIds: []};
    const sections = splitComprehensiveSections(safeComprehensive.markdown);
    const contextSections = sections.filter((section) => isHistoricalContextHeading(section.title));
    const expandedContextSections = sections.filter((section) => isExpandedHistoricalContextHeading(section.title));
    const contextUnit = (matchedSections) => matchedSections.length
      ? {
        markdown: matchedSections.map((section) => section.markdown).join("\n\n"),
        sourceIds: Array.from(new Set(matchedSections.flatMap((section) => inlineCitationIds(section.markdown))))
      }
      : null;
    const context = {
      preview: contextUnit(contextSections),
      expanded: contextUnit(expandedContextSections)
    };
    const contextSourceIds = Array.from(new Set([
      ...(context.preview ? context.preview.sourceIds : []),
      ...(context.expanded ? context.expanded.sourceIds : [])
    ]));
    const deepSections = sections.filter((section) =>
      !isHistoricalContextHeading(section.title) && !isExpandedHistoricalContextHeading(section.title)
    );
    const deepMarkdown = markdownFromComprehensiveSections(deepSections);
    const deepInlineSourceIds = new Set(inlineCitationIds(deepMarkdown));
    return {
      context,
      comprehensive: {
        ...safeComprehensive,
        markdown: deepMarkdown,
        sourceIds: (safeComprehensive.sourceIds || []).filter((sourceId) =>
          !contextSourceIds.includes(sourceId) || deepInlineSourceIds.has(sourceId)
        )
      }
    };
  }

  function clearHistoricalContextPanel() {
    const panel = element("historicalContextPanel");
    panel.hidden = true;
    delete panel.dataset.available;
    const preview = element("historicalContextPreviewDisclosure");
    preview.hidden = true;
    preview.open = false;
    delete preview.dataset.available;
    element("historicalContextDisclosure").open = false;
    element("historicalContextSourceDisclosure").open = false;
    element("historicalContextPreviewContent").replaceChildren();
    element("historicalContextPreviewSources").replaceChildren();
    element("historicalContextContent").replaceChildren();
    element("historicalContextSourceNotes").replaceChildren();
  }

  function renderHistoricalContextPanels(context, sources) {
    clearHistoricalContextPanel();
    if (!context) return;
    const preview = element("historicalContextPreviewDisclosure");
    if (context.preview && context.preview.markdown) {
      renderSafeMarkdown(withoutInlineCitations(context.preview.markdown), element("historicalContextPreviewContent"));
      renderSourceCitations(context.preview.sourceIds, sources || [], element("historicalContextPreviewSources"));
      preview.dataset.available = "true";
      preview.hidden = state.currentPage !== 0;
    }
    if (!context.expanded || !context.expanded.markdown) return;
    const contextCitationIndex = citationTargetIndex(
      buildPageCitationIndex({paragraphs: []}, {sourceIds: []}, context.expanded, sources || []),
      "historicalContextSourceDisclosure",
      "historical-context-source-note"
    );
    renderSafeMarkdown(context.expanded.markdown, element("historicalContextContent"), contextCitationIndex);
    renderHistoricalContextSourceNotes(contextCitationIndex);
    const panel = element("historicalContextPanel");
    panel.dataset.available = "true";
    panel.hidden = state.currentPage !== 0;
  }

  function renderComprehensiveSections(comprehensive, citationIndex) {
    const container = element("comprehensiveSynthesis");
    container.replaceChildren();
    const sections = splitComprehensiveSections(comprehensive.markdown);
    if (!sections.length) {
      replaceWithText(container, "Comprehensive synthesis is still being prepared.");
      return;
    }
    sections.forEach((section) => {
      const disclosure = root.document.createElement("details");
      disclosure.className = "deep-dive-disclosure";
      const summary = root.document.createElement("summary");
      summary.textContent = section.title === "Overview" && state.currentEntry
        ? `${titleForEntry(state.currentEntry)} in one view`
        : section.title;
      const body = root.document.createElement("div");
      body.className = "commentary-body deep-dive-body";
      renderSafeMarkdown(section.markdown, body, citationIndex);
      disclosure.append(summary, body);
      container.appendChild(disclosure);
    });
  }

  function normalizedVerseOfTheDay(selection, entry) {
    if (!selection || !entry || entry.kind !== "chapter" ||
        !/^[A-Z0-9]{2,5}$/.test(String(selection.bookId || "")) ||
        !Number.isInteger(selection.chapter) || !Number.isInteger(selection.verse) ||
        selection.chapter < 1 || selection.verse < 1) return null;
    const passage = (entry.passages || []).find((candidate) =>
      candidate.bookId === selection.bookId && candidate.chapter === selection.chapter
    );
    if (!verseBelongsToPassage(passage, selection.verse)) return null;
    return {bookId: selection.bookId, chapter: selection.chapter, verse: selection.verse};
  }

  function normalizedHenrySourceLink(link, entry, sources) {
    if (!link || !entry || !["chapter", "book_intro"].includes(entry.kind) ||
        typeof link.sourceId !== "string" || !link.sourceId.trim() ||
        typeof link.title !== "string" || !link.title.trim() || link.title.length > 200 ||
        typeof link.note !== "string" || !link.note.trim() || link.note.length > 500 ||
        !(sources || []).some((source) => source && source.sourceId === link.sourceId)) return null;
    let url;
    try {
      url = new URL(String(link.url || ""));
    } catch (_) {
      return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return {
      sourceId: link.sourceId,
      title: link.title.trim(),
      url: url.href,
      note: link.note.trim(),
      label: entry.kind === "book_intro"
        ? "verified full Matthew Henry book-introduction link"
        : "verified full Matthew Henry chapter link"
    };
  }

  function validMhcRuntimeProvenance(shard) {
    return Boolean(shard && typeof shard === "object" &&
      shard.schema_version === "mhc-runtime/v1" && shard.validation_status === "valid" &&
      ["unreviewed", "in_review", "approved", "changes_requested"].includes(shard.review_status) &&
      typeof shard.source_id === "string" && shard.source_id &&
      typeof shard.source_version === "string" && shard.source_version &&
      /^[a-f0-9]{64}$/.test(String(shard.source_archive_sha256 || "")) &&
      typeof shard.source_manifest_ref === "string" && shard.source_manifest_ref &&
      typeof shard.worker_model === "string" && shard.worker_model &&
      typeof shard.prompt_version === "string" && shard.prompt_version &&
      typeof shard.generation_timestamp === "string" && Number.isFinite(Date.parse(shard.generation_timestamp)) &&
      typeof shard.label === "string" && shard.label.trim());
  }

  function normalizedVerseCommentaryShard(shard, entry) {
    if (!validMhcRuntimeProvenance(shard) || !entry || entry.kind !== "chapter" ||
        typeof shard.label !== "string" || !shard.label.trim() ||
        !/^[A-Z0-9]{2,8}$/.test(String(shard.book_id || "")) ||
        !Number.isInteger(shard.chapter) || !shard.records || typeof shard.records !== "object" ||
        Array.isArray(shard.records)) return null;
    const passage = (entry.passages || []).find((candidate) =>
      candidate.bookId === shard.book_id && candidate.chapter === shard.chapter
    );
    if (!passage) return null;
    const verseStart = Number.isInteger(passage.verseStart) ? passage.verseStart : 1;
    const verseEnd = Number.isInteger(passage.verseEnd) ? passage.verseEnd : verseStart + passage.verseCount - 1;
    if (!Number.isInteger(passage.verseCount) || verseEnd - verseStart + 1 !== passage.verseCount) return null;
    const expectedIds = Array.from({length: passage.verseCount}, (_, index) =>
      `${shard.book_id}.${shard.chapter}.${verseStart + index}`
    );
    if (Object.keys(shard.records).length !== expectedIds.length) return null;
    const sourceAtoms = shard.source_atoms;
    const hasSourceLayer = sourceAtoms && typeof sourceAtoms === "object" && !Array.isArray(sourceAtoms);
    if (sourceAtoms !== undefined && !hasSourceLayer) return null;
    if (hasSourceLayer) {
      if (typeof shard.source_layer_note !== "string" || !shard.source_layer_note.trim() || shard.source_layer_note.length > 500) return null;
      for (const [atomId, atom] of Object.entries(sourceAtoms)) {
        if (!atom || typeof atom !== "object" || atom.source_atom_id !== atomId ||
            typeof atom.source_unit_id !== "string" || !atom.source_unit_id ||
            typeof atom.source_reference_label !== "string" || !atom.source_reference_label ||
            !Number.isInteger(atom.sequence) || atom.sequence < 1 ||
            !["heading", "commentary"].includes(atom.atom_type) ||
            typeof atom.text !== "string" || !atom.text.trim() || atom.text.length > 100000 ||
            !/^[a-f0-9]{64}$/.test(String(atom.text_sha256 || ""))) return null;
      }
    }
    for (const verseId of expectedIds) {
      const record = shard.records[verseId];
      if (!record || typeof record !== "object" ||
          typeof record.blurb !== "string" || !record.blurb.trim() || record.blurb.length > 1200 ||
          !["direct", "range-derived", "no-distinct-comment"].includes(record.coverage_type) ||
          typeof record.scope_note !== "string" || !record.scope_note.trim() || record.scope_note.length > 400 ||
          !Array.isArray(record.source_unit_ids) || !record.source_unit_ids.length ||
          record.source_unit_ids.some((sourceUnitId) => typeof sourceUnitId !== "string" || !sourceUnitId) ||
          typeof record.source_reference_label !== "string" || !record.source_reference_label.trim()) return null;
      if (hasSourceLayer) {
        if (!Array.isArray(record.source_atom_ids) || !record.source_atom_ids.length ||
            new Set(record.source_atom_ids).size !== record.source_atom_ids.length ||
            record.source_atom_ids.some((atomId) => !sourceAtoms[atomId] ||
              !record.source_unit_ids.includes(sourceAtoms[atomId].source_unit_id))) return null;
      } else if (record.source_atom_ids !== undefined) return null;
    }
    return shard;
  }

  function normalizedVerseCommentarySet(commentary, entry) {
    const supplied = Array.isArray(commentary && commentary.verseCommentaries)
      ? commentary.verseCommentaries
      : commentary && commentary.verseCommentary ? [commentary.verseCommentary] : [];
    const shards = supplied.map((shard) => normalizedVerseCommentaryShard(shard, entry)).filter(Boolean);
    if (!shards.length || shards.length !== supplied.length) return null;
    const records = {};
    const sourceAtoms = {};
    for (const shard of shards) {
      for (const [recordId, record] of Object.entries(shard.records || {})) {
        if (records[recordId]) return null;
        records[recordId] = record;
      }
      for (const [atomId, atom] of Object.entries(shard.source_atoms || {})) {
        if (sourceAtoms[atomId] && sourceAtoms[atomId].text_sha256 !== atom.text_sha256) return null;
        sourceAtoms[atomId] = atom;
      }
    }
    return {
      label: shards[0].label,
      source_layer_note: "Exact public-domain Matthew Henry commentary used for these condensations; embedded Scripture transcription is omitted.",
      records,
      source_atoms: sourceAtoms,
      shards
    };
  }

  function normalizedBookCommentaryResource(shard, entry) {
    const resource = shard && shard.resource;
    if (!validMhcRuntimeProvenance(shard) || !entry || entry.kind !== "book_intro" ||
        !resource || resource.resource_type !== "book_intro" || resource.resource_id !== `intro-${entry.bookId}` ||
        resource.book_id !== entry.bookId || typeof resource.blurb !== "string" || !resource.blurb.trim() ||
        typeof resource.scope_note !== "string" || !resource.scope_note.trim() ||
        typeof resource.source_reference_label !== "string" || !resource.source_reference_label.trim() ||
        !Array.isArray(resource.source_unit_ids) || !resource.source_unit_ids.length) return null;
    return shard;
  }

  function renderBookCommentaryResource(shard) {
    const container = element("bookCommentaryResource");
    const valid = normalizedBookCommentaryResource(shard, state.currentEntry);
    container.hidden = !valid;
    if (!valid) {
      element("bookCommentaryBlurb").textContent = "";
      element("bookCommentaryReference").textContent = "";
      element("bookCommentaryScope").textContent = "";
      return;
    }
    element("bookCommentaryLabel").textContent = valid.label;
    element("bookCommentaryBlurb").textContent = valid.resource.blurb;
    element("bookCommentaryReference").textContent = `Source: ${valid.resource.source_reference_label}`;
    element("bookCommentaryScope").textContent = valid.resource.scope_note;
  }

  function verseReferenceLabel(selection) {
    if (!selection) return "Selected verse";
    return `${BOOK_NAMES[selection.bookId] || selection.bookId} ${selection.chapter}:${selection.verse}`;
  }

  function selectedDayVerseSelection(payload, entry) {
    const commentary = payload && (payload.commentary || payload.metadata);
    if (!commentary || !entry || commentary.readingId !== entry.readingId) return null;
    return normalizedVerseOfTheDay(commentary && commentary.verseOfTheDay, entry);
  }

  function verseOfDayEsvUrl(selection) {
    const label = verseReferenceLabel(selection);
    return `https://www.esv.org/${label.replace(/\s+/g, "+")}/`;
  }

  function esvReferenceForPassage(passage) {
    if (!passage) return "";
    const book = BOOK_NAMES[passage.bookId] || passage.bookId || "";
    const range = Number.isInteger(passage.verseStart) && Number.isInteger(passage.verseEnd)
      ? `:${passage.verseStart}-${passage.verseEnd}`
      : "";
    return `${book} ${passage.chapter}${range}`.trim();
  }

  function esvUrlForPassages(passages) {
    const references = (Array.isArray(passages) ? passages : []).map(esvReferenceForPassage).filter(Boolean);
    if (!references.length) return "https://www.esv.org/";
    return `https://www.esv.org/${encodeURIComponent(references.join("; ")).replace(/%20/g, "+")}/`;
  }

  function readingRequiresPartitionedScripture(entry, bookMetrics, policy) {
    if (!entry || entry.kind !== "chapter" || !Array.isArray(entry.passages) || !entry.passages.length) return false;
    const fraction = Number(policy && policy.maxBookFraction);
    const configuredTotalLimit = Number(policy && policy.maxTotalCachedVerses);
    const totalLimit = Number.isInteger(configuredTotalLimit) && configuredTotalLimit > 0 ? configuredTotalLimit : 500;
    if (!(fraction > 0 && fraction <= 1)) return false;
    const segments = scriptureDisplaySegments(entry, bookMetrics, policy);
    const totals = new Map();
    for (const passage of entry.passages) {
      const metrics = bookMetrics && bookMetrics[passage.bookId];
      if (!metrics || !Number.isInteger(metrics.verseCount) || !Number.isInteger(passage.verseCount)) return false;
      totals.set(passage.bookId, (totals.get(passage.bookId) || 0) + passage.verseCount);
    }
    return segments.length !== entry.passages.length || entry.passages.reduce((total, passage) => total + passage.verseCount, 0) > totalLimit ||
      Array.from(totals.entries()).some(([bookId, verseCount]) =>
        verseCount > Math.floor(bookMetrics[bookId].verseCount * fraction)
      );
  }

  function scriptureDisplaySegments(entry, bookMetrics, policy) {
    const configuredMax = Number(policy && policy.maxTotalCachedVerses);
    const effectivePolicy = Number.isInteger(configuredMax) && configuredMax > 0
      ? policy
      : {...(policy || {}), maxTotalCachedVerses: 500};
    const core = root.DBRServerCore;
    if (core && typeof core.scriptureDisplaySegments === "function") {
      try {
        return core.scriptureDisplaySegments(entry, bookMetrics, effectivePolicy);
      } catch (_) {}
    }
    const maxBookFraction = Number(effectivePolicy.maxBookFraction);
    const maxDisplayedVerses = Number(effectivePolicy.maxTotalCachedVerses);
    if (!entry || !Array.isArray(entry.passages) || !(maxBookFraction > 0 && maxBookFraction <= 1) ||
        !Number.isInteger(maxDisplayedVerses) || maxDisplayedVerses < 1) return [];
    const segments = [];
    for (const passage of entry.passages) {
      const metrics = bookMetrics && bookMetrics[passage && passage.bookId];
      const startVerse = Number.isInteger(passage && passage.verseStart) ? passage.verseStart : 1;
      const endVerse = Number.isInteger(passage && passage.verseEnd) ? passage.verseEnd : Number(passage && passage.verseCount);
      if (!passage || !Number.isInteger(passage.verseCount) || passage.verseCount < 1 ||
          !metrics || !Number.isInteger(metrics.verseCount) || metrics.verseCount < 1 ||
          !Number.isInteger(startVerse) || !Number.isInteger(endVerse) || endVerse < startVerse ||
          endVerse - startVerse + 1 !== passage.verseCount) return [];
      const segmentLimit = Math.min(maxDisplayedVerses, Math.floor(metrics.verseCount * maxBookFraction));
      if (segmentLimit < 1) return [];
      const segmentCount = Math.ceil(passage.verseCount / segmentLimit);
      if (segmentCount === 1) {
        segments.push({...passage});
        continue;
      }
      const baseLength = Math.floor(passage.verseCount / segmentCount);
      const remainder = passage.verseCount % segmentCount;
      let cursor = startVerse;
      for (let index = 0; index < segmentCount; index += 1) {
        const verseCount = baseLength + (index < remainder ? 1 : 0);
        const verseEnd = cursor + verseCount - 1;
        segments.push({...passage, verseStart: cursor, verseEnd, verseCount});
        cursor = verseEnd + 1;
      }
    }
    return segments;
  }

  function scriptureRequestSelection(entry, bookMetrics, policy, requestedIndex) {
    if (!entry || entry.kind !== "chapter") {
      return {partitioned: false, displaySegments: [], passageIndex: null, requestedPassages: []};
    }
    const displaySegments = scriptureDisplaySegments(entry, bookMetrics, policy);
    const partitioned = readingRequiresPartitionedScripture(entry, bookMetrics, policy);
    const explicitIndex = Number.isInteger(requestedIndex) && requestedIndex >= 0 && requestedIndex < displaySegments.length
      ? requestedIndex
      : null;
    const passageIndex = explicitIndex === null ? (partitioned ? 0 : null) : explicitIndex;
    return {
      partitioned,
      displaySegments,
      passageIndex,
      requestedPassages: passageIndex === null ? entry.passages : [displaySegments[passageIndex]]
    };
  }

  function scripturePassageIndexForSelection(entry, selection) {
    if (!entry || !selection) return null;
    const directIndex = Array.isArray(entry.passages) ? entry.passages.findIndex((passage) =>
      passage.bookId === selection.bookId && passage.chapter === selection.chapter &&
      verseBelongsToPassage(passage, selection.verse)
    ) : -1;
    if (directIndex < 0) return null;
    const metrics = state.plan && state.plan.bookMetrics;
    if (!metrics || !state.policy) return directIndex;
    const index = scriptureDisplaySegments(entry, metrics, state.policy).findIndex((passage) =>
      passage.bookId === selection.bookId && passage.chapter === selection.chapter &&
      verseBelongsToPassage(passage, selection.verse)
    );
    return index >= 0 ? index : null;
  }

  function scripturePrefetchPassageIndex(entry, bookMetrics, policy) {
    return readingRequiresPartitionedScripture(entry, bookMetrics, policy) ? 0 : null;
  }

  function scriptureRetentionTargetCount(entry, bookMetrics, policy) {
    if (!entry || entry.kind !== "chapter" || !Array.isArray(entry.passages)) return 0;
    return readingRequiresPartitionedScripture(entry, bookMetrics, policy) ? 1 : entry.passages.length;
  }

  function scriptureFailureMayRetry(failure) {
    const code = String(failure && failure.code || "");
    return !code || RETRYABLE_SCRIPTURE_CODES.has(code);
  }

  async function requestScriptureWithRetry(request, delayMs) {
    const pauseMs = Number.isFinite(delayMs) ? Math.max(0, delayMs) : SCRIPTURE_RETRY_DELAY_MS;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await request();
        if (attempt === 0 && response && response.available === false && scriptureFailureMayRetry(response)) {
          if (pauseMs) await new Promise((resolve) => root.setTimeout(resolve, pauseMs));
          continue;
        }
        return response;
      } catch (error) {
        if (attempt > 0 || !scriptureFailureMayRetry(error)) throw error;
        if (pauseMs) await new Promise((resolve) => root.setTimeout(resolve, pauseMs));
      }
    }
    throw appError("Scripture provider is unavailable.", "ESV_UNAVAILABLE");
  }

  function normalizedScripturePassageIndex(entry, requestedIndex) {
    return scriptureRequestSelection(
      entry,
      state.plan && state.plan.bookMetrics,
      state.policy,
      requestedIndex
    ).passageIndex;
  }

  function scriptureResponseMatchesRequest(scripture, requestedPassageIndex) {
    return !scripture || !Number.isInteger(requestedPassageIndex) ||
      scripture.passageIndex === requestedPassageIndex;
  }

  function extractNumberedVerseText(passageText, verseNumber) {
    const record = splitNumberedVerses(passageText).find((candidate) => candidate.verse === verseNumber);
    return record ? record.text : "";
  }

  function verseTextFromScripture(scripture, selection) {
    if (!scripture || !selection || !Array.isArray(scripture.passages)) return "";
    const passage = scripture.passages.find((candidate) =>
      candidate.bookId === selection.bookId && candidate.chapter === selection.chapter
    );
    if (!passage) return "";
    if (scripture.isMock === true && scripture.translation === "MOCK") {
      const start = Number.isInteger(passage.verseStart) ? passage.verseStart : 1;
      return String((passage.verses || [])[selection.verse - start] || "");
    }
    return scripture.translation === "ESV"
      ? extractNumberedVerseText(passage.passage, selection.verse)
      : "";
  }

  function rememberedVerseOfDay(readingId, selection) {
    const remembered = state.verseOfDayMemoryByReadingId.get(readingId);
    if (!remembered || !selection || remembered.bookId !== selection.bookId ||
        remembered.chapter !== selection.chapter || remembered.verse !== selection.verse) return null;
    return remembered;
  }

  function rememberVerseOfDayFromScripture(scripture, entry) {
    if (!scripture || !entry) return null;
    const payload = state.privatePayloadByReadingId.get(entry.readingId);
    const selection = selectedDayVerseSelection(payload, entry) ||
      (state.currentEntry && state.currentEntry.readingId === entry.readingId ? state.verseOfTheDay : null);
    const text = verseTextFromScripture(scripture, selection);
    if (!selection || !text) return null;
    const record = {
      readingId: entry.readingId,
      bookId: selection.bookId,
      chapter: selection.chapter,
      verse: selection.verse,
      text,
      isMock: scripture.isMock === true,
      translation: scripture.translation,
      fetchedAt: scripture.fetchedAt || new Date().toISOString()
    };
    state.verseOfDayMemoryByReadingId.set(entry.readingId, record);
    return record;
  }

  function prepareVerseOfTheDay() {
    const section = element("verseOfDaySection");
    const selection = state.verseOfTheDay;
    section.hidden = !selection;
    const quote = element("verseOfDayText");
    const reference = element("verseOfDayReference");
    const label = selection ? verseReferenceLabel(selection) : "";
    if (reference.textContent !== label || quote.hidden) {
      quote.hidden = true;
      quote.textContent = "";
      element("verseOfDayAttribution").hidden = true;
      section.dataset.pending = String(Boolean(selection));
    }
    if (!selection) return;
    reference.textContent = label;
    element("verseOfDayEsvLink").href = verseOfDayEsvUrl(selection);
    const remembered = state.currentEntry && rememberedVerseOfDay(state.currentEntry.readingId, selection);
    if (remembered || verseTextFromScripture(state.currentScripture, selection)) {
      renderVerseOfTheDay(state.currentScripture);
    }
  }

  function renderVerseOfDayUnavailable(message) {
    if (!state.verseOfTheDay) return;
    setReaderStatus("selectedVerse", message || "The selected ESV verse is unavailable. Retry Scripture when connected.", {
      title: "Selected verse unavailable", href: verseOfDayEsvUrl(state.verseOfTheDay), actionLabel: "Open verse on ESV.org"
    });
    element("verseOfDaySection").dataset.pending = "false";
    element("verseOfDayText").hidden = true;
    element("verseOfDayAttribution").hidden = true;
  }

  function renderVerseOfTheDay(scripture) {
    const selection = state.verseOfTheDay;
    if (!selection) return;
    const remembered = state.currentEntry && rememberedVerseOfDay(state.currentEntry.readingId, selection);
    const verseText = verseTextFromScripture(scripture, selection) || remembered && remembered.text || "";
    if (!verseText) {
      renderVerseOfDayUnavailable("The selected verse could not be isolated from the Scripture response. Retry when connected; no alternate translation will be substituted.");
      return;
    }
    const quote = element("verseOfDayText");
    quote.textContent = verseText;
    quote.hidden = false;
    setReaderStatus("selectedVerse", "");
    element("verseOfDaySection").dataset.pending = "false";
    const status = element("verseOfDayState");
    if (scripture && scripture.isMock === true || remembered && remembered.isMock) {
      status.hidden = false;
      status.textContent = "FABRICATED DEVELOPMENT TEXT — not ESV and not a Bible translation.";
      element("verseOfDayAttribution").hidden = true;
    } else {
      status.hidden = true;
      element("verseOfDayAttribution").hidden = false;
    }
  }

  function renderCommentary(commentary, sources) {
    element("sourceAuditDisclosure").hidden = false;
    const overview = element("overviewContent");
    const dailyIntroduction = commentary.dailyIntroduction || {markdown: commentary.overview, sourceIds: []};
    renderSafeMarkdown(dailyIntroduction.markdown || "Orientation unavailable.", overview);
    overview.dataset.pending = "false";
    renderSourceCitations(dailyIntroduction.sourceIds, sources || [], element("overviewSources"));

    const isBookIntroduction = state.currentEntry && state.currentEntry.kind === "book_intro";
    const briefOverview = (commentary.sections || []).find((section) => section.sectionId === "brief-overview");
    const bookIntroduction = element("bookIntroductionContent");
    if (isBookIntroduction) {
      renderSafeMarkdown(commentary.overview || (briefOverview && briefOverview.markdown) || "Book introduction unavailable.", bookIntroduction);
      bookIntroduction.dataset.pending = "false";
      renderSourceCitations(briefOverview && briefOverview.sourceIds || [], sources || [], element("bookIntroductionSources"));
    } else {
      bookIntroduction.replaceChildren();
      element("bookIntroductionSources").replaceChildren();
    }
    renderBookCommentaryResource(commentary.bookCommentary);

    state.currentVerseCommentary = normalizedVerseCommentarySet(commentary, state.currentEntry);
    state.currentHenrySourceLink = normalizedHenrySourceLink(commentary.henrySourceLink, state.currentEntry, sources || []);

    const commentarySummary = normalizedCommentarySummary(commentary);
    const practicalTakeaway = commentary.practicalTakeaway || {markdown: "Practical takeaway unavailable.", sourceIds: []};
    state.verseOfTheDay = normalizedVerseOfTheDay(commentary.verseOfTheDay, state.currentEntry);
    prepareVerseOfTheDay();
    const comprehensivePartition = partitionComprehensiveSynthesis(
      normalizedComprehensiveSynthesis(commentary, isBookIntroduction)
    );
    const comprehensive = comprehensivePartition.comprehensive;
    renderHistoricalContextPanels(comprehensivePartition.context, sources || []);
    const mainPageCitationIndex = buildPageCitationIndex(
      commentarySummary,
      practicalTakeaway,
      {sourceIds: []},
      sources || []
    );
    const deepPageCitationIndex = buildPageCitationIndex(
      {paragraphs: []},
      {sourceIds: []},
      comprehensive,
      sources || []
    );
    const mainCitationIndex = citationTargetIndex(mainPageCitationIndex, "mainSourceDisclosure", "main-source-note");
    const deepCitationIndex = citationTargetIndex(deepPageCitationIndex, "deepSourceDisclosure", "deep-source-note");
    renderCommentarySummary(commentarySummary);
    renderSafeMarkdown(practicalTakeaway.markdown, element("practicalTakeaway"));
    element("commentarySummary").dataset.pending = "false";
    element("practicalTakeaway").dataset.pending = "false";
    renderMainSourceNotes(mainCitationIndex);

    const badge = element("reviewBadge");
    badge.textContent = commentary.publicationStatus === "placeholder" ? "Commentary being prepared" : commentary.publicationStatus;

    renderComprehensiveSections(comprehensive, deepCitationIndex);
    renderDeepSourceNotes(deepCitationIndex);
    element("sourceAuditDisclosure").open = false;

    renderCoverage(commentary.coverage || {}, sources || []);
  }

  function listNode(items, emptyText) {
    if (!items || !items.length) {
      const paragraph = root.document.createElement("p");
      paragraph.textContent = emptyText;
      return paragraph;
    }
    const list = root.document.createElement("ul");
    items.forEach((value) => {
      const item = root.document.createElement("li");
      item.textContent = value;
      list.appendChild(item);
    });
    return list;
  }

  function coverageCard(title, contentNode) {
    const card = root.document.createElement("div");
    card.className = "coverage-card";
    const heading = root.document.createElement("strong");
    heading.textContent = title;
    card.append(heading, contentNode);
    return card;
  }

  function renderCoverage(coverage, sources) {
    const consulted = Number(coverage.consultedCount || 0);
    const included = Number(coverage.includedCount || 0);
    element("coverageIndicator").textContent = `${consulted} consulted · ${included} included`;
    const summary = element("coverageSummary");
    summary.replaceChildren(
      coverageCard("Represented categories", listNode(coverage.representedCategories, "None yet — research has not begun.")),
      coverageCard("Missing categories", listNode(coverage.missingCategories, "No missing categories recorded.")),
      coverageCard("Major disagreements", listNode(coverage.majorDisagreements, "Not yet assessed.")),
      coverageCard("Known limitations", listNode(coverage.limitations, "No limitations recorded."))
    );

    const sourceList = element("sourceList");
    sourceList.replaceChildren();
    if (!sources.length) {
      replaceWithText(sourceList, "No commentary sources are claimed for this reading yet.");
      return;
    }
    sources.forEach((source) => {
      const record = root.document.createElement("article");
      record.className = "source-record";
      const title = root.document.createElement("strong");
      title.textContent = source.title;
      const metadata = root.document.createElement("p");
      metadata.className = "muted";
      metadata.textContent = [source.authorOrOrganization, source.edition, source.publicationDate, source.summaryUseStatus]
        .filter(Boolean).join(" · ");
      record.append(title, metadata);
      const url = safeExternalUrl(source.urlOrCitation);
      if (url) {
        const link = root.document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Open source record";
        record.appendChild(link);
      } else if (source.urlOrCitation) {
        const citation = root.document.createElement("p");
        citation.textContent = source.urlOrCitation;
        record.appendChild(citation);
      }
      sourceList.appendChild(record);
    });
  }

  function setScriptureEsvLink(entry, passageIndex) {
    const displaySegments = scriptureDisplaySegments(entry, state.plan && state.plan.bookMetrics, state.policy);
    const passages = entry && Array.isArray(entry.passages)
      ? Number.isInteger(passageIndex) ? [displaySegments[passageIndex]] : entry.passages
      : [];
    const url = safeExternalUrl(esvUrlForPassages(passages));
    element("openEsvLink").href = url && url.startsWith("https://www.esv.org/") ? url : "https://www.esv.org/";
  }

  function renderScripturePassageControls(entry, activeIndex) {
    const controls = element("scripturePassageControls");
    const tabs = element("scripturePassageTabs");
    const partitioned = readingRequiresPartitionedScripture(
      entry,
      state.plan && state.plan.bookMetrics,
      state.policy
    );
    controls.hidden = !partitioned;
    tabs.replaceChildren();
    if (!partitioned) return;
    const displaySegments = scriptureDisplaySegments(entry, state.plan && state.plan.bookMetrics, state.policy);
    displaySegments.forEach((passage, index) => {
      const button = root.document.createElement("button");
      button.type = "button";
      button.className = "scripture-passage-tab";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", "scriptureContent");
      button.setAttribute("aria-selected", String(index === activeIndex));
      button.tabIndex = index === activeIndex ? 0 : -1;
      button.textContent = esvReferenceForPassage(passage);
      button.addEventListener("click", () => {
        if (!state.currentEntry || state.currentEntry.readingId !== entry.readingId) return;
        loadScripture(entry, {passageIndex: index}).catch(() => {});
      });
      tabs.appendChild(button);
    });
  }

  function renderScriptureUnavailable(message) {
    const exactUrl = safeExternalUrl(element("openEsvLink").href);
    setReaderStatus("scripture", message || "ESV Scripture is unavailable. Open the exact passage on ESV.org.", {
      title: "Scripture unavailable", urgent: true, href: exactUrl, actionLabel: exactUrl ? "Open on ESV.org" : ""
    });
    const content = element("scriptureContent");
    content.dataset.pending = "false";
    content.replaceChildren();
    state.currentScripture = null;
    notifyHighlightEnhancer();
    const remembered = state.currentEntry && rememberedVerseOfDay(state.currentEntry.readingId, state.verseOfTheDay);
    if (remembered) renderVerseOfTheDay(null);
    else renderVerseOfDayUnavailable();
  }

  function highlightContext() {
    if (!state.currentEntry || state.currentEntry.kind !== "chapter" || !state.currentScripture) return null;
    return {
      readingId: state.currentEntry.readingId,
      planVersion: state.plan && state.plan.planVersion,
      entry: state.currentEntry,
      scripture: state.currentScripture,
      verseCommentary: state.currentVerseCommentary,
      henrySourceLink: state.currentHenrySourceLink,
      participants: state.calendarParticipants.slice(),
      session: state.session ? {authorId: state.session.authorId, displayName: state.session.displayName} : null,
      online: serverCallsAllowed()
    };
  }

  function notifyHighlightEnhancer() {
    if (!state.highlightEnhancer || typeof state.highlightEnhancer.render !== "function") return;
    try {
      Promise.resolve(state.highlightEnhancer.render(highlightContext())).catch(() => {});
    } catch (_) {}
  }

  function notifyHighlightCommentaryUpdate() {
    const enhancer = state.highlightEnhancer;
    if (!enhancer || typeof enhancer.updateCommentary !== "function") return;
    try { enhancer.updateCommentary(highlightContext()); } catch (_) {}
  }

  function registerHighlightEnhancer(enhancer) {
    state.highlightEnhancer = enhancer && typeof enhancer.render === "function" ? enhancer : null;
    notifyHighlightEnhancer();
  }

  async function ensureCurrentHighlightAccess(readingId, options) {
    if (!state.currentEntry || state.currentEntry.readingId !== readingId) return false;
    return recoverServerAccess(options);
  }

  async function listCurrentHighlights(readingId) {
    if (!await ensureCurrentHighlightAccess(readingId)) {
      throw appError("Shared highlights require a confirmed connection.", "OFFLINE_HIGHLIGHTS_UNAVAILABLE");
    }
    return state.adapter.listHighlights(readingId);
  }

  async function submitCurrentHighlightEvent(payload) {
    if (!await ensureCurrentHighlightAccess(payload.readingId)) {
      throw appError("Shared highlights require a confirmed connection.", "OFFLINE_HIGHLIGHTS_UNAVAILABLE");
    }
    return state.adapter.submitHighlightEvent(payload);
  }

  function renderScripture(scripture) {
    const content = element("scriptureContent");
    content.replaceChildren();
    content.dataset.pending = "false";
    setReaderStatus("scripture", "");
    state.currentScripture = scripture;
    // Keep an explicit library segment active even when the complete daily
    // occurrence is small enough that ordinary reading does not need tabs.
    state.activeScripturePassageIndex = scripture && Number.isInteger(scripture.passageIndex)
      ? scripture.passageIndex
      : null;
    renderScripturePassageControls(state.currentEntry, state.activeScripturePassageIndex);

    if (scripture && scripture.isMock === true && scripture.translation === "MOCK") {
      element("translationLabel").textContent = "MOCK — not ESV";
      element("scriptureHeading").textContent = scripture.canonical;
      const notice = root.document.createElement("div");
      notice.className = "mock-notice";
      notice.textContent = scripture.notice;
      content.appendChild(notice);
      (scripture.passages || [{canonical: scripture.canonical, verses: scripture.verses || []}]).forEach((passage) => {
        const section = root.document.createElement("section");
        section.className = "scripture-passage";
        const heading = root.document.createElement("h3");
        heading.textContent = passage.canonical;
        const start = Number.isInteger(passage.verseStart) ? passage.verseStart : 1;
        const list = root.document.createElement("ol");
        list.className = "mock-verses";
        passage.verses.forEach((verse, index) => {
          const item = root.document.createElement("li");
          item.dataset.verse = String(start + index);
          const number = root.document.createElement("span");
          number.className = "verse-number";
          number.textContent = String(start + index);
          const text = root.document.createElement("span");
          text.textContent = verse;
          item.append(number, text);
          list.appendChild(item);
        });
        section.append(heading, list);
        content.appendChild(section);
      });
      renderVerseOfTheDay(scripture);
      notifyHighlightEnhancer();
      markStartupMilestone("scriptureVisible");
      return;
    }

    const passages = scripture && Array.isArray(scripture.passages) ? scripture.passages : [];
    if (!scripture || scripture.available === false || scripture.translation !== "ESV" || !passages.length ||
        passages.some((passage) => !passage.passage)) {
      renderScriptureUnavailable();
      return;
    }
    element("translationLabel").textContent = "Page 2 · ESV Scripture";
    element("scriptureHeading").textContent = scripture.partitioned === true
      ? titleForEntry(state.currentEntry)
      : scripture.canonical || titleForEntry(state.currentEntry);
    passages.forEach((passage) => {
      const section = root.document.createElement("section");
      section.className = "scripture-passage";
      const heading = root.document.createElement("h3");
      heading.textContent = passage.canonical;
      const pre = root.document.createElement("pre");
      pre.textContent = passage.passage;
      section.append(heading, pre);
      content.appendChild(section);
    });
    const esvUrl = safeExternalUrl(scripture.esvUrl);
    if (esvUrl && esvUrl.startsWith("https://www.esv.org/")) element("openEsvLink").href = esvUrl;
    rememberVerseOfDayFromScripture(scripture, state.currentEntry);
    renderVerseOfTheDay(scripture);
    notifyHighlightEnhancer();
    markStartupMilestone("scriptureVisible");
  }

  async function persistScripture(scripture) {
    if (!scripture || scripture.translation !== "ESV") return;
    const allEntries = await state.store.getAll("scriptureCache");
    const existingEntries = [];
    for (const entry of allEntries) {
      if (entry.policyVersion !== state.policy.policyVersion) await state.store.delete("scriptureCache", entry.cacheKey);
      else existingEntries.push(entry);
    }
    const readingEntries = existingEntries.filter((entry) => entry.readingId === scripture.readingId);
    if (scripture.cacheAllowed === false || !state.policy.offlinePersistenceAllowed) {
      for (const entry of readingEntries) await state.store.delete("scriptureCache", entry.cacheKey);
      await updateCacheInspector();
      return;
    }
    const entry = state.plan && state.plan.entries.find((candidate) => candidate.readingId === scripture.readingId);
    if (!entry || !Array.isArray(scripture.passages)) return;
    const displaySegments = scriptureDisplaySegments(entry, state.plan.bookMetrics, state.policy);
    let existing = existingEntries;
    for (const passage of scripture.passages) {
      const passageIndex = displaySegments.findIndex((candidate) => candidate.bookId === passage.bookId &&
        candidate.chapter === passage.chapter &&
        (candidate.verseStart || 1) === (passage.verseStart || 1) &&
        (candidate.verseEnd || candidate.verseCount) === (passage.verseEnd || passage.verseCount));
      if (passageIndex < 0 || !passage.passage) continue;
      const candidate = {
        cacheKey: `ESV:${scripture.readingId}:${passageIndex}`,
        readingId: scripture.readingId,
        passageIndex,
        translation: "ESV",
        bookId: passage.bookId,
        chapter: passage.chapter,
        verseStart: passage.verseStart,
        verseEnd: passage.verseEnd,
        canonical: passage.canonical,
        passage: passage.passage,
        verseCount: passage.verseCount,
        bookVerseCount: passage.bookVerseCount,
        fetchedAt: scripture.fetchedAt || new Date().toISOString(),
        esvUrl: passage.esvUrl,
        policyVersion: state.policy.policyVersion
      };
      const plan = root.DBRProviderPolicy.planCacheWrite(existing, candidate, state.policy);
      for (const item of plan.evicted || []) await state.store.delete("scriptureCache", item.cacheKey);
      if (plan.accepted) await state.store.put("scriptureCache", plan.entryToWrite);
      existing = plan.entriesToKeep.slice();
      if (plan.accepted) existing.push(plan.entryToWrite);
    }
    await updateCacheInspector();
  }

  async function cachedScripture(entry, requestedPassageIndex) {
    if (!entry || entry.kind !== "chapter") return null;
    const records = (await state.store.getAll("scriptureCache"))
      .filter((candidate) => candidate.readingId === entry.readingId);
    if (!state.policy.offlinePersistenceAllowed) {
      for (const record of records) await state.store.delete("scriptureCache", record.cacheKey);
      return null;
    }
    const usable = [];
    for (const record of records) {
      if (record.policyVersion !== state.policy.policyVersion ||
          root.DBRProviderPolicy.isExpired(record, state.policy, Date.now())) {
        await state.store.delete("scriptureCache", record.cacheKey);
      } else {
        usable.push(record);
      }
    }
    const selection = scriptureRequestSelection(
      entry,
      state.plan.bookMetrics,
      state.policy,
      requestedPassageIndex
    );
    const {partitioned, displaySegments, passageIndex} = selection;
    // An explicit library selection remains one cache shard even if the normal
    // daily occurrence can be displayed together.  Without an explicit index,
    // retain the normal whole-occurrence cache behavior.
    const requiredIndices = passageIndex === null ? displaySegments.map((_, index) => index) : [passageIndex];
    const selected = requiredIndices.map((index) => usable.find((record) => record.passageIndex === index));
    if (selected.some((record) => !record)) return null;
    const passages = selected.map((record) => ({
      bookId: record.bookId,
      chapter: record.chapter,
      verseStart: record.verseStart,
      verseEnd: record.verseEnd,
      canonical: record.canonical,
      passage: record.passage,
      verseCount: record.verseCount,
      bookVerseCount: record.bookVerseCount,
      esvUrl: record.esvUrl
    }));
    return {
      available: true,
      readingId: entry.readingId,
      translation: "ESV",
      canonical: passages.map((passage) => passage.canonical).join("; "),
      passages,
      verseCount: passages.reduce((total, passage) => total + passage.verseCount, 0),
      fetchedAt: selected.reduce((latest, record) => latest > record.fetchedAt ? latest : record.fetchedAt, ""),
      esvUrl: esvUrlForPassages(passageIndex === null ? entry.passages : [displaySegments[passageIndex]]),
      readingEsvUrl: esvUrlForPassages(entry.passages),
      partitioned,
      passageIndex,
      passageCount: partitioned ? displaySegments.length : entry.passages.length,
      passageOptions: partitioned ? displaySegments.map((passage, index) => ({
        index,
        bookId: passage.bookId,
        chapter: passage.chapter,
        canonical: esvReferenceForPassage(passage),
        esvUrl: esvUrlForPassages([passage])
      })) : [],
      policyVersion: state.policy.policyVersion,
      cacheAllowed: true
    };
  }

  function privateRecordIsFresh(record, nowInput, planVersion) {
    const now = Number.isFinite(nowInput) ? nowInput : Date.now();
    return Boolean(record && record.payload && Number.isFinite(Date.parse(record.expiresAt)) &&
      Date.parse(record.expiresAt) > now && (!planVersion || record.planVersion === planVersion));
  }

  function privatePayloadIsPrepared(payload, entry) {
    const commentary = payload && (payload.commentary || payload.metadata);
    if (!entry || !commentary || commentary.readingId !== entry.readingId ||
        privatePayloadNeedsBlockingRefresh(payload) || !privatePayloadHasRenderableShape(payload)) return false;
    if (commentary.schemaVersion === "commentary/v3") return readingPreparationReport(payload, entry).prepared;
    if (!["commentary/v1", "commentary/v2"].includes(commentary.schemaVersion)) return false;
    const summary = normalizedCommentarySummary(commentary);
    const comprehensive = normalizedComprehensiveSynthesis(commentary, entry.kind === "book_intro");
    const sourceIds = Array.from(new Set([...summary.paragraphs.flatMap(paragraph => paragraph.sourceIds || []), ...comprehensive.sourceIds || []]));
    return readingPreparationReport({...payload, commentary: {...commentary, schemaVersion: "commentary/v3",
      dailyIntroduction: commentary.dailyIntroduction || {markdown: commentary.overview, sourceIds},
      commentarySummary: summary, comprehensiveSynthesis: comprehensive}}, entry).prepared;
  }

  function privatePayloadHasRenderableShape(payload) {
    const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const commentary = payload && (payload.commentary || payload.metadata);
    if (!object(commentary) || !Array.isArray(payload.sources) || !payload.sources.every(object)) return false;
    const citedText = value => object(value) && typeof value.markdown === "string" &&
      Array.isArray(value.sourceIds) && value.sourceIds.every(id => typeof id === "string");
    for (const key of ["dailyIntroduction", "practicalTakeaway", "comprehensiveSynthesis"]) {
      if (commentary[key] !== undefined && !citedText(commentary[key])) return false;
    }
    if (commentary.commentarySummary !== undefined && (!object(commentary.commentarySummary) ||
        !Array.isArray(commentary.commentarySummary.paragraphs) || !commentary.commentarySummary.paragraphs.every(citedText))) return false;
    for (const key of ["sections", "keyInsights"]) {
      if (commentary[key] !== undefined && (!Array.isArray(commentary[key]) || !commentary[key].every(citedText))) return false;
    }
    if (commentary.coverage !== undefined && (!object(commentary.coverage) ||
        ["representedCategories", "missingCategories", "majorDisagreements", "limitations"].some(key =>
          commentary.coverage[key] !== undefined && (!Array.isArray(commentary.coverage[key]) ||
            !commentary.coverage[key].every(value => typeof value === "string"))))) return false;
    return true;
  }

  function privateRecordIsUsable(record, entry, context, now, planVersion) {
    return Boolean(record && record.readingId === (entry && entry.readingId) &&
      (record.cacheContext === context || !record.cacheContext && context === "apps-script") &&
      privateRecordIsFresh(record, now, planVersion) && privatePayloadIsPrepared(record.payload, entry));
  }

  function privateCacheContext() {
    return state.adapter && state.adapter.cacheContext || "apps-script";
  }

  function studyWordCount(value) {
    return String(value || "")
      .replace(/\{\{cite:[^}]+\}\}/g, "")
      .replace(/[#*_`>\[\]()]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  }

  function substantiveStudyText(value, minimumWords) {
    const text = String(value || "").trim();
    if (studyWordCount(text) < minimumWords) return false;
    return !/(?:study notes?|commentary|orientation|synthesis|takeaway).{0,45}(?:not yet (?:prepared|available)|unavailable|being prepared|preparation pending)/i.test(text);
  }

  function preparationEntry(entryInput, commentary) {
    if (entryInput && typeof entryInput === "object") return entryInput;
    const shard = commentary && (commentary.verseCommentary ||
      (Array.isArray(commentary.verseCommentaries) && commentary.verseCommentaries[0]));
    const readingId = typeof entryInput === "string" ? entryInput : commentary && commentary.readingId;
    if (commentary && commentary.bookCommentary) return {readingId, kind: "book_intro", bookId: commentary.bookCommentary.resource && commentary.bookCommentary.resource.book_id};
    if (shard && shard.book_id && Number.isInteger(shard.chapter)) {
      return {
        readingId,
        kind: "chapter",
        bookId: shard.book_id,
        chapter: shard.chapter,
        passages: [{bookId: shard.book_id, chapter: shard.chapter, verseCount: Object.keys(shard.records || {}).length}]
      };
    }
    return {readingId, kind: "chapter", passages: []};
  }

  function chapterPassagesAreConfigured(entry) {
    return Boolean(entry && entry.kind === "chapter" && Array.isArray(entry.passages) && entry.passages.length &&
      entry.passages.every((passage) => passage && /^[A-Z0-9]{2,8}$/.test(String(passage.bookId || "")) &&
        Number.isInteger(passage.chapter) && passage.chapter > 0 &&
        Number.isInteger(passage.verseCount) && passage.verseCount > 0));
  }

  function verseCommentaryIsComplete(commentary, entry) {
    if (!chapterPassagesAreConfigured(entry)) return false;
    const supplied = Array.isArray(commentary && commentary.verseCommentaries)
      ? commentary.verseCommentaries
      : commentary && commentary.verseCommentary ? [commentary.verseCommentary] : [];
    if (supplied.length !== entry.passages.length) return false;
    return entry.passages.every((passage, passageIndex) => {
      const shard = supplied[passageIndex];
      if (!shard || shard.schema_version !== "mhc-runtime/v1" || shard.validation_status !== "valid" ||
          !["in_review", "approved"].includes(shard.review_status) || shard.book_id !== passage.bookId ||
          shard.chapter !== passage.chapter || !substantiveStudyText(shard.source_layer_note, 5)) return false;
      const records = shard.records && typeof shard.records === "object" ? shard.records : {};
      const atoms = shard.source_atoms && typeof shard.source_atoms === "object" ? shard.source_atoms : {};
      const startVerse = Number.isInteger(passage.verseStart) ? passage.verseStart : 1;
      const expectedIds = Array.from({length: passage.verseCount}, (_, index) =>
        `${passage.bookId}.${passage.chapter}.${startVerse + index}`
      );
      if (Object.keys(records).length !== expectedIds.length) return false;
      return expectedIds.every((recordId) => {
        const record = records[recordId];
        if (!record || !substantiveStudyText(record.blurb, 4) ||
            !substantiveStudyText(record.scope_note, 2) || !String(record.source_reference_label || "").trim() ||
            !Array.isArray(record.source_unit_ids) || !record.source_unit_ids.length ||
            !Array.isArray(record.source_atom_ids) || !record.source_atom_ids.length) return false;
        return record.source_atom_ids.every((atomId) => {
          const atom = atoms[atomId];
          return Boolean(atom && atom.source_unit_id && atom.source_reference_label && substantiveStudyText(atom.text, 3));
        });
      });
    });
  }

  function bookCommentaryIsComplete(commentary, entry) {
    const shard = commentary && commentary.bookCommentary;
    const resource = shard && shard.resource;
    return Boolean(entry && entry.kind === "book_intro" && shard && shard.schema_version === "mhc-runtime/v1" &&
      shard.validation_status === "valid" && ["in_review", "approved"].includes(shard.review_status) &&
      resource && resource.book_id === entry.bookId && resource.resource_type === "book_intro" &&
      substantiveStudyText(resource.blurb, 20) && Array.isArray(resource.source_unit_ids) && resource.source_unit_ids.length &&
      String(resource.source_reference_label || "").trim());
  }

  function citedPreparationSourceIds(commentary) {
    const ids = new Set();
    const add = (values) => (Array.isArray(values) ? values : []).forEach((value) => {
      if (typeof value === "string" && value) ids.add(value);
    });
    add(commentary && commentary.dailyIntroduction && commentary.dailyIntroduction.sourceIds);
    (commentary && commentary.commentarySummary && Array.isArray(commentary.commentarySummary.paragraphs)
      ? commentary.commentarySummary.paragraphs : []).forEach((paragraph) => add(paragraph.sourceIds));
    add(commentary && commentary.practicalTakeaway && commentary.practicalTakeaway.sourceIds);
    add(commentary && commentary.comprehensiveSynthesis && commentary.comprehensiveSynthesis.sourceIds);
    add(commentary && commentary.henrySourceLink ? [commentary.henrySourceLink.sourceId] : []);
    return ids;
  }

  function readingPreparationReport(payload, entryInput) {
    const commentary = payload && (payload.commentary || payload.metadata);
    const entry = preparationEntry(entryInput, commentary);
    const expectedReadingId = entry && entry.readingId;
    const generation = commentary && commentary.generation;
    const metadataReady = Boolean(commentary && commentary.readingId &&
      (!expectedReadingId || commentary.readingId === expectedReadingId) && commentary.schemaVersion === "commentary/v3" &&
      ["draft", "reviewed", "published"].includes(commentary.publicationStatus) && generation &&
      ["in_review", "approved"].includes(generation.humanReviewStatus) &&
      /^[a-f0-9]{64}$/.test(String(generation.contentHash || "")));
    const introduction = commentary && commentary.dailyIntroduction;
    const summaryParagraphs = commentary && commentary.commentarySummary &&
      Array.isArray(commentary.commentarySummary.paragraphs) ? commentary.commentarySummary.paragraphs : [];
    const takeaway = commentary && commentary.practicalTakeaway;
    const synthesis = commentary && commentary.comprehensiveSynthesis;
    const citedSourceIds = citedPreparationSourceIds(commentary);
    const sources = payload && Array.isArray(payload.sources) ? payload.sources : [];
    const henrySourceLinkReady = Boolean(normalizedHenrySourceLink(commentary && commentary.henrySourceLink, entry, sources));
    const sourceById = new Map(sources.map((source) => [source && source.sourceId, source]));
    const sourceRecordsReady = metadataReady && citedSourceIds.size >= 2 &&
      [...citedSourceIds].every((sourceId) => {
        const source = sourceById.get(sourceId);
        return Boolean(source && String(source.title || "").trim() && String(source.urlOrCitation || "").trim());
      });
    const components = [
      {id: "metadata", label: "reviewed study metadata", ready: metadataReady},
      {
        id: "orientation",
        label: "orientation",
        ready: metadataReady && introduction && substantiveStudyText(introduction.markdown, 20) &&
          Array.isArray(introduction.sourceIds) && introduction.sourceIds.length > 0
      },
      entry && entry.kind === "book_intro"
        ? {
          id: "book-overview",
          label: henrySourceLinkReady
            ? "verified full Matthew Henry book-introduction link"
            : "Matthew Henry book overview",
          ready: metadataReady && (bookCommentaryIsComplete(commentary, entry) || henrySourceLinkReady)
        }
        : {id: "scripture", label: "ESV passage configuration", ready: chapterPassagesAreConfigured(entry)},
      ...(entry && entry.kind === "book_intro" ? [] : [{
        id: "henry",
        label: henrySourceLinkReady
          ? "verified full Matthew Henry chapter link"
          : "Matthew Henry verse commentary with full source text",
        ready: metadataReady && (verseCommentaryIsComplete(commentary, entry) || henrySourceLinkReady)
      }]),
      {
        id: "main-synthesis",
        label: "main commentary synthesis",
        ready: metadataReady && summaryParagraphs.length > 0 &&
          summaryParagraphs.every((paragraph) => substantiveStudyText(paragraph.markdown, 20) &&
            Array.isArray(paragraph.sourceIds) && paragraph.sourceIds.length > 0)
      },
      {
        id: "verse-of-the-day",
        label: "verse of the day",
        ready: entry && entry.kind === "book_intro" ? true : metadataReady && Boolean(normalizedVerseOfTheDay(commentary && commentary.verseOfTheDay, entry))
      },
      {
        id: "takeaway",
        label: "practical takeaway",
        ready: metadataReady && takeaway && substantiveStudyText(takeaway.markdown, 5) &&
          Array.isArray(takeaway.sourceIds) && takeaway.sourceIds.length > 0
      },
      {
        id: "comprehensive-synthesis",
        label: "comprehensive synthesis",
        ready: metadataReady && synthesis && substantiveStudyText(synthesis.markdown, 100) &&
          Array.isArray(synthesis.sourceIds) && synthesis.sourceIds.length > 0
      },
      {id: "sources", label: "traceable source records", ready: sourceRecordsReady}
    ];
    const missing = components.filter((component) => !component.ready);
    return {
      schemaVersion: READING_PREPARATION_SCHEMA,
      readingId: expectedReadingId || commentary && commentary.readingId || null,
      prepared: missing.length === 0,
      components,
      missingComponentIds: missing.map((component) => component.id),
      missingComponents: missing.map((component) => component.label)
    };
  }

  function readingContentIsPrepared(payload, entryInput) {
    return readingPreparationReport(payload, entryInput).prepared;
  }

  function hasCompleteHenryVerseLayer(payload, entryInput) {
    const commentary = payload && (payload.commentary || payload.metadata);
    const entry = preparationEntry(entryInput, commentary);
    return Boolean(entry && entry.kind === "chapter" && verseCommentaryIsComplete(commentary, entry));
  }

  function evaluateContentReadiness(entriesInput, payloadsInput, startIndexInput, targetInput) {
    const entries = Array.isArray(entriesInput) ? entriesInput : [];
    const payloads = payloadsInput instanceof Map
      ? payloadsInput
      : new Map(Object.entries(payloadsInput && typeof payloadsInput === "object" ? payloadsInput : {}));
    const startIndex = Math.min(entries.length, Math.max(0, Number.isInteger(startIndexInput) ? startIndexInput : 0));
    const remaining = entries.length - startIndex;
    const target = Math.min(remaining, Math.max(0, Number.isInteger(targetInput) ? targetInput : 3));
    let consecutiveReady = 0;
    let nextGapEntry = null;
    let nextGapReport = null;
    const reports = [];
    for (let offset = 0; offset < target; offset += 1) {
      const entry = entries[startIndex + offset];
      const report = readingPreparationReport(entry && payloads.get(entry.readingId), entry || null);
      reports.push(report);
      if (!entry || !report.prepared) {
        nextGapEntry = entry || null;
        nextGapReport = report;
        break;
      }
      consecutiveReady += 1;
    }
    return {
      consecutiveReady,
      target,
      readyThroughEntry: consecutiveReady ? entries[startIndex + consecutiveReady - 1] : null,
      nextGapEntry,
      nextGapReport,
      reports,
      state: target === 0 || consecutiveReady >= target ? "green" : consecutiveReady === 0 ? "critical" : "warning"
    };
  }

  function evaluatePreparationReadiness({entries = [], schedule = {}, preparedIds = new Set(), payloads = new Map(),
    authenticatedPayloads = new Map(),
    service = null, now = Date.now()} = {}) {
    const start = schedule.status === "pilot_complete" ? entries.length : Math.max(0, schedule.calendarDayIndex - 1);
    const horizon = entries.slice(start, start + 8);
    const payloadMap = payloads instanceof Map ? payloads : new Map(Object.entries(payloads || {}));
    const buffer = service && service.buffer;
    const measured = Boolean(buffer && buffer.effectiveDate === calendarDateInTimeZone(now, "America/Detroit") &&
      buffer.measurementComplete === true && Array.isArray(buffer.readingIds) &&
      Array.isArray(buffer.devotionalGaps) && Array.isArray(buffer.henryGaps) && Array.isArray(buffer.fallbackReadingIds));
    const rows = horizon.map(entry => {
      const authenticated = authenticatedPayloads.get(entry.readingId);
      const payload = authenticated || payloadMap.get(entry.readingId);
      const report = payload ? readingPreparationReport(payload, entry) : null;
      const measuredHere = !authenticated && measured && buffer.readingIds.includes(entry.readingId);
      const commentary = payload && (payload.commentary || payload.metadata);
      const bookIntro = entry.kind === "book_intro";
      let devotionalReady = measuredHere ? !buffer.devotionalGaps.includes(entry.readingId) : !report || report.prepared;
      if (bookIntro && report) {
        // The legacy report's book-overview component represents the optional
        // Henry attachment. The panel needs the devotional overview itself.
        const sections = commentary && Array.isArray(commentary.sections) ? commentary.sections : [];
        const overview = commentary && commentary.overview || sections.find(section => section?.sectionId === "brief-overview")?.markdown;
        devotionalReady = substantiveStudyText(overview, 20) &&
          report.missingComponentIds.every(id => id === "book-overview");
      }
      const devotional = preparedIds.has(entry.readingId) && devotionalReady;
      const fallback = !bookIntro && (measuredHere ? buffer.fallbackReadingIds.includes(entry.readingId)
        : commentary && normalizedHenrySourceLink(commentary.henrySourceLink, entry, payload.sources));
      const henry = bookIntro || (measuredHere ? !buffer.henryGaps.includes(entry.readingId) && !fallback
        : report && hasCompleteHenryVerseLayer(payload, entry));
      return {entry, report, devotional, complete: devotional && Boolean(henry),
        henryMissing: devotional && Boolean(report || measuredHere) && !henry,
        fallback: devotional && !henry && Boolean(fallback)};
    });
    const prefix = (field) => { const gap = rows.findIndex(row => !row[field]); return gap < 0 ? rows.length : gap; };
    const consecutiveReady = prefix("devotional");
    const completeConsecutiveReadings = prefix("complete");
    const completeFutureDays = Math.max(0, completeConsecutiveReadings - 1);
    const heartbeatAt = service && service.lastRunAt;
    const heartbeatTime = Date.parse(heartbeatAt);
    const heartbeatKnown = Number.isFinite(heartbeatTime) && heartbeatTime <= now;
    const heartbeatAgeHours = heartbeatKnown ? (now - heartbeatTime) / 3600000 : null;
    const heartbeatStale = heartbeatKnown && heartbeatAgeHours >= 30;
    const blocked = Boolean(service && (["blocked", "approval_required"].includes(service.state) || service.blockerRequiresResolution || service.hasUnresolvedLaneError ||
      Object.values(service.lanes || {}).some(row => ["blocked", "error"].includes(row.lastOutcome))));
    const fallbackCount = rows.filter(row => row.fallback).length;
    const futureTarget = Math.max(0, rows.length - 1);
    const todayMissing = rows[0]?.devotional === false;
    const tomorrowMissing = rows[1]?.devotional === false;
    const todayHenryMissing = rows[0]?.henryMissing === true;
    const tomorrowHenryMissing = rows[1]?.henryMissing === true;
    const shortBuffer = completeFutureDays < Math.min(4, futureTarget);
    const red = service?.state === "approval_required" || (rows.length > 0 && (!heartbeatKnown || heartbeatStale ||
      todayMissing || tomorrowMissing || todayHenryMissing || tomorrowHenryMissing ||
      (shortBuffer && (blocked || completeFutureDays < 3))));
    return {target: rows.length, consecutiveReady, completeConsecutiveReadings, completeFutureDays, futureTarget,
      devotionalMissingCount: rows.filter(row => !row.devotional).length,
      henryMissingCount: rows.filter(row => row.henryMissing).length, fallbackCount,
      heartbeatKnown, heartbeatAt: heartbeatKnown ? heartbeatAt : null, heartbeatAgeHours, heartbeatStale, blocked,
      todayMissing, tomorrowMissing, todayHenryMissing, tomorrowHenryMissing,
      nextGapEntry: rows.find(row => !row.complete)?.entry || null,
      nextGapReport: rows.find(row => !row.complete)?.report || null,
      readyThroughEntry: consecutiveReady ? horizon[consecutiveReady - 1] : null,
      state: red ? "critical" : shortBuffer ? "warning" : "green"};
  }

  function publicationReadiness(entries, schedule, preparedIds, service, now) {
    return evaluatePreparationReadiness({entries, schedule, preparedIds, service, now});
  }

  function currentContentReadiness() {
    const now = Date.now();
    const service = state.bootstrap && state.bootstrap.preparationStatus;
    const proof = state.verifiedPreparation;
    const statusTime = Date.parse(service && service.lastRunAt);
    const proofIsCurrent = proof && state.plan && state.config && proof.planVersion === state.plan.planVersion &&
      proof.sessionEpoch === state.readerSessionEpoch &&
      proof.effectiveDate === calendarDateInTimeZone(now, state.config.timezone) &&
      (!Number.isFinite(statusTime) || proof.startedAt >= statusTime);
    return evaluatePreparationReadiness({entries: state.plan && state.plan.entries || [],
      schedule: state.plan && state.config ? calculateSchedule(state.plan, state.config, now) : {},
      preparedIds: state.preparedReadingIds, payloads: state.privatePayloadByReadingId,
      authenticatedPayloads: proofIsCurrent ? proof.payloads : new Map(), service, now});
  }

  function bootstrapRecordIsFresh(record, nowInput, credential) {
    const now = Number.isFinite(nowInput) ? nowInput : Date.now();
    return Boolean(record && record.readingId === BOOTSTRAP_CACHE_KEY &&
      record.schemaVersion === BOOTSTRAP_CACHE_SCHEMA && record.payload &&
      record.authorId && credential && credential.authorId === record.authorId &&
      Number.isFinite(Date.parse(record.expiresAt)) && Date.parse(record.expiresAt) > now &&
      record.payload.session && record.payload.session.authorId === record.authorId &&
      !(record.payload.plan && record.payload.plan.planVersion === "celebration-y3q4-bridge-2026-v1" &&
        !/^[a-f0-9]{64}$/.test(String(record.payload.plan.calendarRevision || ""))));
  }

  async function cachedBootstrapForCredential(credential) {
    const record = await state.store.get("privateContent", BOOTSTRAP_CACHE_KEY);
    if (!bootstrapRecordIsFresh(record, Date.now(), credential)) {
      if (record) await state.store.delete("privateContent", BOOTSTRAP_CACHE_KEY);
      return null;
    }
    return record.payload;
  }

  async function persistBootstrap(bootstrap) {
    const maxAgeSeconds = Number(bootstrap && bootstrap.config &&
      bootstrap.config.privateContentCacheMaxAgeSeconds || 0);
    if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0 || maxAgeSeconds > 1209600) return;
    const cachedAt = new Date();
    const session = bootstrap.session || {};
    const payload = {
      mode: bootstrap.mode,
      appBuildId: bootstrap.appBuildId,
      appUrl: bootstrap.appUrl,
      config: bootstrap.config,
      plan: bootstrap.plan,
      preparedReadingIds: bootstrap.preparedReadingIds,
      preparationStatus: bootstrap.preparationStatus,
      providerPolicy: bootstrap.providerPolicy,
      session: {authorId: session.authorId, displayName: session.displayName},
      participants: (bootstrap.participants || []).map((participant) => ({
        authorId: participant.authorId,
        displayName: participant.displayName
      })),
      sources: bootstrap.sources || []
    };
    await state.store.put("privateContent", {
      readingId: BOOTSTRAP_CACHE_KEY,
      schemaVersion: BOOTSTRAP_CACHE_SCHEMA,
      authorId: session.authorId,
      planVersion: bootstrap.plan.planVersion,
      cachedAt: cachedAt.toISOString(),
      expiresAt: new Date(cachedAt.getTime() + maxAgeSeconds * 1000).toISOString(),
      payload
    });
  }

  async function cachedPrivatePayload(readingId) {
    const record = await readingStep("cache-lookup", () => state.store.get("privateContent", readingId));
    const context = privateCacheContext();
    const entry = state.plan && state.plan.entries.find(item => item.readingId === readingId);
    if (!hasPreparedReading(entry) || !privateRecordIsUsable(record, entry, context, Date.now(), state.plan && state.plan.planVersion)) {
      if (record) await state.store.delete("privateContent", readingId);
      state.privatePayloadByReadingId.delete(readingId);
      return null;
    }
    state.privatePayloadByReadingId.set(readingId, record.payload);
    return record.payload;
  }

  function privatePayloadRevision(payload) {
    const commentary = payload && (payload.commentary || payload.metadata);
    if (!commentary) return "";
    return [
      commentary.commentaryVersion || "",
      commentary.generation && commentary.generation.contentHash || "",
      commentary.verseCommentary && commentary.verseCommentary.generation_timestamp || "",
      ...(Array.isArray(commentary.verseCommentaries)
        ? commentary.verseCommentaries.map((shard) => shard && shard.generation_timestamp || "") : []),
      commentary.henrySourceLink && commentary.henrySourceLink.url || "",
      commentary.bookCommentary && commentary.bookCommentary.generation_timestamp || ""
    ].join(":");
  }

  function privatePayloadNeedsBlockingRefresh(payload) {
    const commentary = payload && (payload.commentary || payload.metadata);
    const generation = commentary && commentary.generation;
    return !commentary || commentary.publicationStatus === "placeholder" ||
      !generation || !["in_review", "approved"].includes(generation.humanReviewStatus) ||
      !/^[a-f0-9]{64}$/.test(String(generation.contentHash || ""));
  }

  async function persistPrivatePayload(readingId, payload, request) {
    const context = captureReadingView(readingId);
    if (request && !privatePayloadRequests.canAccept(readingId, request)) return false;
    const entry = state.plan && state.plan.entries.find(item => item.readingId === readingId);
    const commentary = payload && (payload.commentary || payload.metadata);
    if (!entry || !commentary || commentary.readingId !== readingId) {
      throw appError("Private commentary did not match the selected reading.", "CONTENT_MISMATCH");
    }
    if (!privatePayloadIsPrepared(payload, entry)) {
      throw appError("The fresh private study is not a validated prepared reading.", "CONTENT_INVALID");
    }
    if (request) privatePayloadRequests.accept(readingId, request);
    const previous = state.privatePayloadByReadingId.get(readingId);
    state.privatePayloadByReadingId.set(readingId, payload);
    const maxAgeSeconds = Number(state.config && state.config.privateContentCacheMaxAgeSeconds || 0);
    if (Number.isInteger(maxAgeSeconds) && maxAgeSeconds > 0 && maxAgeSeconds <= 1209600) {
      const cachedAt = new Date();
      await readingStep("cache-write", () => state.store.put("privateContent", {
        readingId,
        cacheContext: privateCacheContext(),
        planVersion: state.plan.planVersion,
        cachedAt: cachedAt.toISOString(),
        expiresAt: new Date(cachedAt.getTime() + maxAgeSeconds * 1000).toISOString(),
        payload
      }));
    }
    if (!readerSessionIsCurrent(context) || request && !privatePayloadRequests.isCurrent(readingId, request)) return false;
    commentaryRefresh.confirm(readingId);
    if ((state.readingUnavailableId === readingId || previous && privatePayloadRevision(previous) !== privatePayloadRevision(payload)) &&
        readingViewIsCurrent(context)) {
      const commentary = payload && (payload.commentary || payload.metadata);
      if (commentary && commentary.readingId === readingId) {
        const wasUnavailable = state.readingUnavailableId === readingId;
        try { renderCommentary(commentary, payload.sources || state.sources || []); }
        catch (error) { throw tagReaderFailure(error, "render-study"); }
        state.readingUnavailableId = null;
        setReadingDiscussionAvailable(true);
        notifyHighlightCommentaryUpdate();
        if (wasUnavailable) {
          if (state.currentEntry.kind === "chapter") loadScripture(state.currentEntry).catch(() => {});
          refreshComments({background: true, readingId}).catch(() => {});
        }
      }
    }
    return true;
  }

  function mayUseOfflineFallback(error) {
    return !error || !["AUTH_REQUIRED", "ACCESS_DENIED", "WRONG_EXECUTION_IDENTITY", "READER_CODE_REQUIRED",
      "READER_CODE_INVALID", "CONTENT_ACCESS_DENIED"].includes(error.code);
  }

  function explicitAccessFailure(error) {
    return Boolean(error && ["AUTH_REQUIRED", "ACCESS_DENIED", "WRONG_EXECUTION_IDENTITY",
      "READER_CODE_REQUIRED", "READER_CODE_INVALID", "CONTENT_ACCESS_DENIED"].includes(error.code));
  }

  function contentServiceFailure(error) {
    return Boolean(error && ["CONTENT_INVALID", "CONTENT_MISMATCH", "SOURCE_REGISTRY_INVALID",
      "INVALID_MANIFEST", "INVALID_PLAN", "PLAN_VERSION_MISMATCH", "INVALID_SERVER_CONFIG"].includes(error.code));
  }

  function commentStoreFailure(error) {
    return Boolean(error && ["COMMENT_STORE_BUSY", "COMMENT_STORE_UNAVAILABLE"].includes(error.code));
  }

  function transportFailure(error) {
    return Boolean(!error || ["BRIDGE_UNAVAILABLE", "SERVER_ERROR", "SERVER_TIMEOUT", "SERVER_UNAVAILABLE"].includes(error.code));
  }

  function recoverableContentFailure(error) {
    return Boolean(error && (contentServiceFailure(error) || ["RATE_LIMITED", "READING_NOT_FOUND", "INVALID_READING", "OFFLINE_CONTENT_UNAVAILABLE"].includes(error.code) ||
      ["BRIDGE_UNAVAILABLE", "SERVER_ERROR", "SERVER_TIMEOUT", "SERVER_UNAVAILABLE"].includes(error.code)));
  }

  const FATAL_CODES = new Set(["UNAVAILABLE", "CLIENT_TYPE_ERROR", "CLIENT_RANGE_ERROR", "CLIENT_SYNTAX_ERROR",
    "LOCAL_STORAGE_FULL", "AUTH_REQUIRED", "ACCESS_DENIED", "WRONG_EXECUTION_IDENTITY", "READER_CODE_REQUIRED",
    "READER_CODE_INVALID", "CONTENT_ACCESS_DENIED", "CONTENT_INVALID", "CONTENT_MISMATCH", "SOURCE_REGISTRY_INVALID",
    "INVALID_MANIFEST", "INVALID_PLAN", "PLAN_VERSION_MISMATCH", "INVALID_SERVER_CONFIG", "RATE_LIMITED",
    "BRIDGE_UNAVAILABLE", "SERVER_ERROR", "SERVER_TIMEOUT", "SERVER_UNAVAILABLE", "OFFLINE_CONTENT_UNAVAILABLE",
    "COMMENT_STORE_BUSY", "COMMENT_STORE_UNAVAILABLE", "HIGHLIGHT_STORE_BUSY", "HIGHLIGHT_STORE_UNAVAILABLE",
    "READING_NOT_FOUND", "INVALID_READING"]);
  const FATAL_PHASES = new Set(["startup", "reading-open", "library-open", "content-refresh"]);
  const READER_OPERATIONS = new Set(["unknown", "cached-discussion", "draft-restore", "cache-lookup",
    "payload-fetch", "payload-validation", "cache-write", "render-study", "cache-inspector"]);

  function tagReaderFailure(error, operation) {
    if (error && typeof error === "object" && READER_OPERATIONS.has(operation) && !readerFailureOperations.has(error)) {
      readerFailureOperations.set(error, operation);
    }
    return error;
  }

  async function readingStep(operation, work) {
    try { return await work(); } catch (error) { throw tagReaderFailure(error, operation); }
  }

  function safeFatalErrorCode(error) {
    if (error && FATAL_CODES.has(error.code)) return error.code;
    const names = new Map([["TypeError", "CLIENT_TYPE_ERROR"], ["RangeError", "CLIENT_RANGE_ERROR"],
      ["SyntaxError", "CLIENT_SYNTAX_ERROR"], ["QuotaExceededError", "LOCAL_STORAGE_FULL"]]);
    return names.get(error && error.name) || "UNAVAILABLE";
  }

  function fatalDiagnosticKey() {
    return "dbr-reader-last-fatal/v1:" + (root.location ? new URL("./", root.location.href).pathname : "local");
  }

  function readFatalDiagnostic() {
    try {
      const raw = root.localStorage.getItem(fatalDiagnosticKey());
      if (!raw || raw.length > 512) return null;
      const value = JSON.parse(raw);
      if (!value || !FATAL_CODES.has(value.code) || !FATAL_PHASES.has(value.phase) ||
          typeof value.at !== "string" || value.at.length > 40 || !Number.isFinite(Date.parse(value.at))) return null;
      return {code: value.code, at: value.at, phase: value.phase,
        operation: READER_OPERATIONS.has(value.operation) ? value.operation : "unknown"};
    } catch (_) { return null; }
  }

  function recordFatalDiagnostic(error, phase) {
    const diagnostic = {code: safeFatalErrorCode(error), at: new Date().toISOString(),
      phase: FATAL_PHASES.has(phase) ? phase : state.view === "reading" ? "reading-open" : "startup",
      operation: error && typeof error === "object" && readerFailureOperations.get(error) || "unknown"};
    state.lastFatal = diagnostic;
    // Public codes/times only. No message, stack, reading, identity or credential.
    try { root.localStorage.setItem(fatalDiagnosticKey(), JSON.stringify(diagnostic)); } catch (_) {}
    const inspector = element("cacheInspector");
    if (inspector) {
      let previous = {};
      try { previous = JSON.parse(inspector.textContent); } catch (_) {}
      inspector.textContent = JSON.stringify({...previous, lastFatal: diagnostic}, null, 2);
    }
    return diagnostic;
  }

  function retainedCalendarFailureStatus(error) {
    if (contentServiceFailure(error)) return "Study service update is incomplete · saved calendar retained";
    if (commentStoreFailure(error)) return "Shared discussion is unavailable · saved calendar retained";
    if (transportFailure(error)) return "Offline · showing both readers’ last saved progress.";
    return "Shared discussion update needs attention · saved calendar retained";
  }

  function retainedOutboxFailureStatus(error) {
    if (contentServiceFailure(error)) return "Study service update is incomplete · comment saved locally";
    if (commentStoreFailure(error)) return "Shared discussion is unavailable · comment saved locally";
    if (transportFailure(error)) return "Offline · comment saved locally";
    if (error && ["REVISION_CONFLICT", "COMMENT_EMPTY", "COMMENT_FORBIDDEN", "COMMENT_INVALID",
      "COMMENT_NOT_FOUND", "COMMENT_TOO_LARGE", "INVALID_COMMENT_EVENT", "INVALID_REVISION"].includes(error.code)) {
      return "Comment update needs attention · saved locally";
    }
    return "Comment sync needs attention · saved locally";
  }

  function serverCallsAllowed() {
    return Boolean(state.adapter && (state.adapter.kind === "mock" || state.serverAccessConfirmed));
  }

  async function recoverServerAccess(options) {
    if (serverCallsAllowed()) return true;
    if (!state.adapter || state.adapter.kind !== "apps-script" || !state.plan || !state.session) return false;
    const force = Boolean(options && options.force);
    const now = Date.now();
    if (!force && state.lastAccessRecoveryFailureAt && now - state.lastAccessRecoveryFailureAt < 15000) return false;
    try {
      const confirmed = Boolean(await confirmServerAccess({
        expectedAuthorId: state.session.authorId,
        hadCachedShell: true
      }));
      state.lastAccessRecoveryFailureAt = confirmed ? 0 : now;
      return confirmed;
    } catch (error) {
      if (explicitAccessFailure(error)) {
        handleFatalError(error);
        return null;
      }
      state.lastAccessRecoveryFailureAt = now;
      return false;
    }
  }

  async function readingPayloadWithCache(readingId) {
    const context = captureReadingView(readingId);
    const cached = await cachedPrivatePayload(readingId);
    if (!readingViewIsCurrent(context)) throw appError("The reading selection changed.", "CONTENT_INVALID");
    if (cached) return {payload: cached, source: "cache"};
    for (const id of ["overviewContent", "commentarySummary", "bookIntroductionContent"]) {
      element(id).dataset.pending = "true";
    }
    const access = await recoverServerAccess();
    if (!readingViewIsCurrent(context)) throw appError("The reading selection changed.", "CONTENT_INVALID");
    if (access === null) throw appError("Secure reader access was denied.", "AUTH_REQUIRED");
    if (!access) {
      throw appError("This reading has not been downloaded and secure access is not yet confirmed.", "OFFLINE_CONTENT_UNAVAILABLE");
    }
    try {
      const request = privatePayloadRequests.begin([readingId]);
      const payload = await readingStep("payload-fetch", () => state.adapter.getReadingPayload(readingId));
      if (!readingViewIsCurrent(context)) throw appError("The reading selection changed.", "CONTENT_INVALID");
      const accepted = await readingStep("payload-validation", () => persistPrivatePayload(readingId, payload, request));
      const current = accepted ? payload : state.privatePayloadByReadingId.get(readingId);
      const entry = state.plan.entries.find(item => item.readingId === readingId);
      if (!privatePayloadIsPrepared(current, entry)) throw appError("No validated current study is available.", "CONTENT_INVALID");
      return {payload: current, source: accepted ? "network" : "cache"};
    } catch (error) {
      if (!readingViewIsCurrent(context)) throw error;
      if (!recoverableContentFailure(error)) throw error;
      const fallback = await cachedPrivatePayload(readingId);
      if (!fallback) throw error;
      return {payload: fallback, source: "cache"};
    }
  }

  function createPrivatePayloadRequestTracker() {
    const latest = new Map();
    let epoch = 0;
    let sequence = 0;
    function canAccept(readingId, request) {
      const current = latest.get(readingId);
      return request.epoch === epoch && request.readingIds.has(readingId) &&
        (!current || current.sequence <= request.sequence);
    }
    return {
      begin(readingIds, {supersedeOnStart = true} = {}) {
        const request = {epoch, sequence: ++sequence, readingIds: new Set(readingIds)};
        if (supersedeOnStart) {
          for (const readingId of request.readingIds) latest.set(readingId, request);
        }
        return request;
      },
      canAccept,
      accept(readingId, request) {
        latest.set(readingId, request);
      },
      isCurrent(readingId, request) { return latest.get(readingId) === request; },
      clear() {
        epoch += 1;
        latest.clear();
      }
    };
  }

  function createCommentaryRefreshController(options) {
    const delays = options.retryDelays || [5000, 15000, 30000];
    const now = options.now || Date.now;
    const setTimer = options.setTimer || ((callback, delay) => root.setTimeout(callback, delay));
    const clearTimer = options.clearTimer || ((timer) => root.clearTimeout(timer));
    let current = {readingId: null, phase: "idle", attempt: 0, checkedAt: null};
    let timer = null;
    let pending = null;
    let epoch = 0;
    function emit(values) {
      current = {...current, ...values};
      options.onChange({...current});
    }
    function cancelTimer() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    }
    function clear() {
      epoch += 1;
      cancelTimer();
      pending = null;
      current = {readingId: null, phase: "idle", attempt: 0, checkedAt: null, errorCode: null};
      options.onChange({...current});
    }
    function select(readingId) {
      if (current.readingId === readingId) return;
      clear();
      if (readingId) emit({readingId, phase: "saved"});
    }
    function confirm(readingId) {
      if (!readingId || current.readingId !== readingId) return;
      epoch += 1;
      cancelTimer();
      emit({phase: "confirmed", attempt: 0, checkedAt: now(), errorCode: null, contentUnavailable: false});
    }
    function unavailable(readingId, errorCode) {
      select(readingId);
      cancelTimer();
      emit({phase: "unavailable", contentUnavailable: true, errorCode: FATAL_CODES.has(errorCode) ? errorCode : "UNAVAILABLE"});
    }
    function pause() {
      cancelTimer();
      if (current.phase === "retrying") emit({phase: "saved"});
    }
    function request(restart = true) {
      const readingId = current.readingId;
      if (!readingId || !options.isActive(readingId)) return Promise.resolve({state: "inactive"});
      if (pending) return pending;
      cancelTimer();
      const token = ++epoch;
      emit({phase: "checking", attempt: restart ? 1 : current.attempt + 1});
      const run = Promise.resolve().then(() => options.refresh(readingId)).catch(() => ({state: "failed"}))
        .then((result) => {
          if (token !== epoch || current.readingId !== readingId) return result;
          emit({errorCode: result.errorCode && FATAL_CODES.has(result.errorCode) ? result.errorCode : null});
          if (result.state === "refreshed") confirm(readingId);
          else if (result.state === "denied" || result.state === "inactive") clear();
          else if (result.state === "retryable" && delays[current.attempt - 1] !== undefined &&
              options.isActive(readingId)) {
            emit({phase: "retrying"});
            timer = setTimer(() => {
              timer = null;
              return request(false);
            }, delays[current.attempt - 1]);
          } else emit({phase: result.state === "retryable" && !options.isActive(readingId) ? "saved" : "failed"});
          return result;
        }).finally(() => { if (pending === run) pending = null; });
      pending = run;
      return run;
    }
    return {select, confirm, unavailable, pause, clear, request, snapshot: () => ({...current})};
  }

  function commentaryRefreshPresentation(snapshot) {
    const phases = {
      saved: "Commentary update not yet checked",
      checking: "Checking commentary for updates…",
      retrying: "Saved commentary · retrying update check…",
      failed: "Saved commentary · couldn’t check for updates",
      unavailable: "Study unavailable for this reading · retry to check content"
    };
    if (snapshot.contentUnavailable) {
      phases.saved = "Study unavailable for this reading";
      phases.checking = "Checking unavailable study content…";
      phases.retrying = "Study unavailable · retrying content check…";
      phases.failed = "Study unavailable · couldn’t load content";
    }
    const checkedTime = snapshot.checkedAt === null ? "" : new Intl.DateTimeFormat(undefined, {
      hour: "numeric", minute: "2-digit"
    }).format(new Date(snapshot.checkedAt));
    return {
      text: snapshot.phase === "confirmed" ? `Commentary checked at ${checkedTime}` :
        (phases[snapshot.phase] || "") + (checkedTime ? ` · last checked at ${checkedTime}` : "") +
        (snapshot.errorCode && FATAL_CODES.has(snapshot.errorCode) ? ` · error ${snapshot.errorCode}` : ""),
      retryVisible: ["saved", "retrying", "failed", "unavailable"].includes(snapshot.phase)
    };
  }

  function renderCommentaryRefreshStatus(snapshot) {
    if (!snapshot.readingId || !snapshot.contentUnavailable && !["retrying", "failed"].includes(snapshot.phase)) {
      setReaderStatus("commentary", "");
      return;
    }
    const presentation = commentaryRefreshPresentation(snapshot);
    setReaderStatus("commentary", presentation.text, {
      title: snapshot.contentUnavailable ? "Study unavailable" : "Couldn’t refresh commentary",
      urgent: snapshot.contentUnavailable,
      action: () => retryOpenReadingSync().catch(() => {}), actionLabel: "Retry commentary"
    });
  }

  async function revalidateOpenReading(entry) {
    if (!entry || !hasPreparedReading(entry)) {
      return {state: "offline"};
    }
    const existing = state.readingRevalidationById.get(entry.readingId);
    if (existing) return existing;
    const context = captureReadingView(entry.readingId);
    const run = async () => {
      const access = await recoverServerAccess();
      if (!readingViewIsCurrent(context)) return {state: "not_open"};
      if (access === null) return {state: "denied"};
      if (!access) return {state: "retryable"};
      try {
        const request = privatePayloadRequests.begin([entry.readingId]);
        const payload = await readingStep("payload-fetch", () => state.adapter.getReadingPayload(entry.readingId));
        if (!readingViewIsCurrent(context)) return {state: "not_open"};
        const commentary = payload && (payload.commentary || payload.metadata);
        if (!commentary || commentary.readingId !== entry.readingId) {
          throw appError("Private commentary did not match the selected reading.", "CONTENT_MISMATCH");
        }
        const accepted = await readingStep("payload-validation", () => persistPrivatePayload(entry.readingId, payload, request));
        return {state: accepted ? "refreshed" : "retryable"};
      } catch (error) {
        if (handleCurrentRequestDenial(error, context, "content-refresh")) return {state: "denied"};
        if (!readingViewIsCurrent(context)) return {state: "not_open"};
        if (recoverableContentFailure(error)) return {state: "retryable", errorCode: safeFatalErrorCode(error)};
        handleFatalError(error, "content-refresh");
        return {state: "failed"};
      }
    };
    const pending = run();
    state.readingRevalidationById.set(entry.readingId, pending);
    try {
      return await pending;
    } finally {
      if (state.readingRevalidationById.get(entry.readingId) === pending) {
        state.readingRevalidationById.delete(entry.readingId);
      }
    }
  }

  function syncScriptureMemoryWindow() {
    const entries = priorityReadingEntries(state.plan, state.schedule, HOT_READING_COUNT);
    const allowed = new Set(entries.filter((entry) => entry.kind === "chapter").map((entry) => entry.readingId));
    for (const readingId of state.scriptureMemoryByReadingId.keys()) {
      if (!allowed.has(readingId)) state.scriptureMemoryByReadingId.delete(readingId);
    }
    for (const readingId of state.verseOfDayMemoryByReadingId.keys()) {
      if (!allowed.has(readingId)) state.verseOfDayMemoryByReadingId.delete(readingId);
    }
    return entries;
  }

  function resetScriptureMemory() {
    state.scriptureMemoryEpoch += 1;
    state.scriptureMemoryByReadingId = new Map();
    state.scriptureRequestByReadingId = new Map();
    state.verseOfDayMemoryByReadingId = new Map();
    state.activeScripturePassageIndex = null;
    state.priorityPrefetchPromise = null;
  }

  async function getScriptureForReading(entry, options) {
    syncScriptureMemoryWindow();
    const passageIndex = normalizedScripturePassageIndex(entry, options && options.passageIndex);
    const retainFullPassage = !options || options.retainFullPassage !== false;
    const persist = !options || options.persist !== false;
    const remembered = state.scriptureMemoryByReadingId.get(entry.readingId);
    if (remembered && remembered.passageIndex === passageIndex) {
      return {scripture: remembered, source: "memory"};
    }
    const requestKey = `${entry.readingId}:${passageIndex === null ? "all" : passageIndex}`;
    let pending = state.scriptureRequestByReadingId.get(requestKey);
    if (!pending) {
      pending = requestScriptureWithRetry(() => state.adapter.getScripture(entry.readingId, passageIndex))
        .finally(() => state.scriptureRequestByReadingId.delete(requestKey));
      state.scriptureRequestByReadingId.set(requestKey, pending);
    }
    const memoryEpoch = state.scriptureMemoryEpoch;
    const scripture = await pending;
    if (scripture && scripture.readingId && scripture.readingId !== entry.readingId) {
      throw appError("Scripture did not match the requested reading.", "CONTENT_MISMATCH");
    }
    if (!scriptureResponseMatchesRequest(scripture, passageIndex)) {
      throw appError("Scripture did not match the selected chapter.", "CONTENT_MISMATCH");
    }
    const currentPriorityIds = new Set(priorityReadingEntries(state.plan, state.schedule, HOT_READING_COUNT)
      .map((candidate) => candidate.readingId));
    if (retainFullPassage && scripture && scripture.available !== false &&
        ["ESV", "MOCK"].includes(scripture.translation) && memoryEpoch === state.scriptureMemoryEpoch &&
        currentPriorityIds.has(entry.readingId)) {
      state.scriptureMemoryByReadingId.set(entry.readingId, scripture);
    }
    if (scripture && scripture.available !== false && ["ESV", "MOCK"].includes(scripture.translation)) {
      rememberVerseOfDayFromScripture(scripture, entry);
      if (persist && scripture.translation === "ESV") await persistScripture(scripture);
    }
    return {scripture, source: "network"};
  }

  async function loadScripture(entry, options) {
    const context = captureReadingView(entry.readingId);
    const token = ++state.scriptureRequestToken;
    const passageIndex = normalizedScripturePassageIndex(entry, options && options.passageIndex);
    const displayed = state.activeScripturePassageIndex === passageIndex ? state.currentScripture : null;
    state.activeScripturePassageIndex = passageIndex;
    setScriptureEsvLink(entry, passageIndex);
    renderScripturePassageControls(entry, passageIndex);
    if (!displayed) {
      state.currentScripture = null;
      notifyHighlightEnhancer();
      element("scriptureContent").replaceChildren();
    }
    prepareVerseOfTheDay();
    const cached = state.policy.offlinePersistenceAllowed
      ? await cachedScripture(entry, passageIndex)
      : null;
    if (token !== state.scriptureRequestToken || !readingViewIsCurrent(context)) return;
    if (cached && !displayed) renderScripture(cached);
    if (!cached && !displayed) element("scriptureContent").dataset.pending = "true";
    if (!serverCallsAllowed()) {
      if (!cached && !displayed) {
        renderScriptureUnavailable("This ESV passage is not saved on this device. Connect to stream it or open the exact passage on ESV.org.");
      }
      return;
    }
    try {
      const result = await getScriptureForReading(entry, {passageIndex});
      const scripture = result.scripture;
      if (token !== state.scriptureRequestToken || !readingViewIsCurrent(context)) return;
      if (scripture && scripture.available === false) throw appError("Scripture provider is unavailable.", scripture.code || "ESV_UNAVAILABLE");
      renderScripture(scripture);
    } catch (error) {
      if (token !== state.scriptureRequestToken || !readingViewIsCurrent(context)) return;
      const fallback = cached || displayed || (state.policy.offlinePersistenceAllowed
        ? await cachedScripture(entry, passageIndex)
        : null);
      if (token !== state.scriptureRequestToken || !readingViewIsCurrent(context)) return;
      if (fallback) {
        if (state.currentScripture !== fallback) renderScripture(fallback);
        setReaderStatus("scripture", "Saved Scripture is shown. The live refresh did not complete.", {
          title: "Couldn’t refresh Scripture"
        });
      } else if (error && error.code === "PROVIDER_DISPLAY_LIMIT") {
        renderScriptureUnavailable("This passage cannot be shown within the current ESV display limits. Open the exact passage on ESV.org.");
      } else {
        renderScriptureUnavailable("ESV Scripture is unavailable. Retry when connected or open the exact passage on ESV.org; no alternate translation will be substituted.");
      }
    }
  }

  function fullCalendarDate(value) {
    const parts = parseDateOnly(value);
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric"
    }).format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)));
  }

  function monthHeading(value) {
    const parts = parseDateOnly(value);
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      month: "long",
      year: "numeric"
    }).format(new Date(Date.UTC(parts.year, parts.month - 1, 1, 12)));
  }

  function shiftMonth(value, offset) {
    const parts = parseDateOnly(value);
    const date = new Date(Date.UTC(parts.year, parts.month - 1 + offset, 1));
    return dateOnlyFromParts({year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: 1});
  }

  function shortOpenDate(value) {
    const parts = parseDateOnly(value);
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      month: "long",
      day: "numeric"
    }).format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)));
  }

  function completionSet(readingId) {
    return state.completionByReadingId.get(readingId) || new Set();
  }

  function deriveCurrentReaderCompletion() {
    const completed = new Set();
    if (!state.session) return completed;
    state.completionByReadingId.forEach((authors, readingId) => {
      if (authors.has(state.session.authorId)) completed.add(readingId);
    });
    return completed;
  }

  function selectCalendarDate(date, options) {
    state.selectedCalendarDate = date;
    renderCalendar();
    if (options && options.focus) element("openSelectedReading").focus({preventScroll: true});
  }

  function renderLibraryPicker(preferred) {
    const panel = element("libraryPicker");
    const bookSelect = element("libraryBookSelect");
    const resourceSelect = element("libraryResourceSelect");
    const openButton = element("libraryOpenButton");
    if (!panel || !bookSelect || !resourceSelect || !openButton || !state.plan) return;
    const catalog = buildPreparedLibraryCatalog(state.plan, state.preparedReadingIds);
    state.libraryCatalog = catalog;
    panel.hidden = false;
    const requestedBookId = preferred && preferred.bookId || bookSelect.value;
    const requestedResourceKey = preferred && preferred.resourceKey || resourceSelect.value;
    const selectedBook = catalog.books.find((book) => book.bookId === requestedBookId && book.prepared) ||
      catalog.books.find((book) => book.prepared) || null;

    bookSelect.replaceChildren();
    catalog.books.forEach((book) => {
      const option = root.document.createElement("option");
      option.value = book.bookId;
      option.textContent = book.label;
      option.disabled = !book.prepared;
      bookSelect.appendChild(option);
    });
    bookSelect.disabled = !selectedBook;
    if (!selectedBook) {
      resourceSelect.replaceChildren();
      resourceSelect.disabled = true;
      openButton.disabled = true;
      return;
    }
    bookSelect.value = selectedBook.bookId;
    resourceSelect.replaceChildren();
    selectedBook.resources.forEach((resource) => {
      const option = root.document.createElement("option");
      option.value = resource.key;
      option.textContent = resource.displayLabel || resource.label;
      option.disabled = !resource.prepared;
      resourceSelect.appendChild(option);
    });
    const selectedResource = selectedBook.resources.find((resource) => resource.key === requestedResourceKey && resource.prepared) ||
      selectedBook.resources.find((resource) => resource.prepared) || null;
    resourceSelect.disabled = !selectedResource;
    if (!selectedResource) {
      openButton.disabled = true;
      return;
    }
    resourceSelect.value = selectedResource.key;
    openButton.disabled = false;
    openButton.dataset.resourceKey = selectedResource.key;
    openButton.setAttribute("aria-label", `Open ${selectedBook.label}, ${selectedResource.displayLabel || selectedResource.label}`);
  }

  function clearLibraryPicker() {
    state.libraryCatalog = null;
    state.currentLibraryResource = null;
    const panel = element("libraryPicker");
    if (panel) panel.hidden = true;
  }

  async function openSelectedLibraryResource() {
    const resourceKey = element("libraryOpenButton").dataset.resourceKey;
    const resource = catalogResourceByKey(state.libraryCatalog, resourceKey);
    if (!resource || !resource.prepared || !hasPreparedReading({readingId: resource.readingId})) {
      setReaderStatus("reader", "That study is not prepared yet");
      return;
    }
    await openReading(resource.readingId, {libraryMode: true, libraryResource: resource});
  }

  function renderCalendarLegend() {
    const legend = element("calendarParticipantLegend");
    legend.replaceChildren();
    const prepared = root.document.createElement("span");
    const swatch = root.document.createElement("span");
    swatch.className = "calendar-prepared-swatch";
    swatch.setAttribute("aria-hidden", "true");
    prepared.append(swatch, root.document.createTextNode("Sage background = study prepared"));
    legend.appendChild(prepared);
    state.calendarParticipants.forEach((participant, index) => {
      const item = root.document.createElement("span");
      const dot = root.document.createElement("span");
      dot.className = `participant-dot participant-color-${index}`;
      dot.dataset.complete = "true";
      dot.setAttribute("aria-hidden", "true");
      item.append(dot, root.document.createTextNode(participant.displayName));
      legend.appendChild(item);
    });
    const note = root.document.createElement("span");
    note.className = "calendar-legend-note";
    note.textContent = "Filled dot = commented";
    legend.appendChild(note);
  }

  function showSelectedDayVerse(selection, entry, scripture, pendingMessage) {
    const panel = element("selectedDayVerse");
    if (!selection || !entry) {
      panel.hidden = true;
      setReaderStatus("calendarVerse", "");
      return;
    }
    panel.hidden = false;
    const link = element("selectedDayVerseLink");
    const rememberedVerse = rememberedVerseOfDay(entry.readingId, selection);
    const isMock = Boolean(scripture && scripture.isMock === true && scripture.translation === "MOCK" ||
      rememberedVerse && rememberedVerse.isMock);
    link.textContent = `${verseReferenceLabel(selection)} · ${isMock ? "MOCK" : "ESV"}`;
    link.href = verseOfDayEsvUrl(selection);
    const verseText = verseTextFromScripture(scripture, selection) || rememberedVerse && rememberedVerse.text || "";
    const quote = element("selectedDayVerseText");
    const notice = element("selectedDayVerseNoticeDisclosure");
    if (verseText) {
      quote.textContent = verseText;
      quote.hidden = false;
      element("selectedDayVerseStatus").textContent = isMock
        ? "FABRICATED DEVELOPMENT TEXT — not ESV and not a Bible translation."
        : "";
      setReaderStatus("calendarVerse", "");
      notice.hidden = isMock;
    } else {
      quote.textContent = "";
      quote.hidden = true;
      notice.hidden = true;
      element("selectedDayVerseStatus").textContent = "";
      if (pendingMessage && state.view === "home") {
        setReaderStatus("calendarVerse", pendingMessage, {title: "Calendar verse unavailable"});
      }
    }
    panel.dataset.pending = "false";
  }

  async function loadSelectedDayVerse(day, token) {
    let payload = state.privatePayloadByReadingId.get(day.entry.readingId) ||
      await cachedPrivatePayload(day.entry.readingId);
    if (token !== state.selectedVerseRequestToken || state.selectedCalendarDate !== day.date) return;
    if (!payload && serverCallsAllowed()) {
      element("selectedDayVerse").dataset.pending = "true";
      try {
        let pending = state.privatePayloadRequestByReadingId.get(day.entry.readingId);
        if (!pending) {
          const request = privatePayloadRequests.begin([day.entry.readingId]);
          pending = state.adapter.getReadingPayload(day.entry.readingId)
            .then(async (result) => {
              const accepted = await persistPrivatePayload(day.entry.readingId, result, request);
              return accepted ? result : state.privatePayloadByReadingId.get(day.entry.readingId) || result;
            })
            .finally(() => state.privatePayloadRequestByReadingId.delete(day.entry.readingId));
          state.privatePayloadRequestByReadingId.set(day.entry.readingId, pending);
        }
        payload = await pending;
      } catch {
        payload = null;
      }
    }
    if (token !== state.selectedVerseRequestToken || state.selectedCalendarDate !== day.date) return;
    const selection = selectedDayVerseSelection(payload, day.entry);
    if (selection) {
      const rememberedVerse = rememberedVerseOfDay(day.entry.readingId, selection);
      if (rememberedVerse) {
        showSelectedDayVerse(selection, day.entry, null);
        return;
      }
      const remembered = state.scriptureMemoryByReadingId.get(day.entry.readingId);
      if (remembered) {
        showSelectedDayVerse(selection, day.entry, remembered);
        if (verseTextFromScripture(remembered, selection)) return;
      }
      const selectionIndex = scripturePassageIndexForSelection(day.entry, selection);
      if (state.policy.offlinePersistenceAllowed) {
        const cached = await cachedScripture(day.entry, selectionIndex);
        if (token !== state.selectedVerseRequestToken || state.selectedCalendarDate !== day.date) return;
        if (cached && verseTextFromScripture(cached, selection)) {
          rememberVerseOfDayFromScripture(cached, day.entry);
          showSelectedDayVerse(selection, day.entry, cached);
          if (!serverCallsAllowed()) return;
        }
      }
      const isPriorityReading = priorityReadingEntries(state.plan, state.schedule, HOT_READING_COUNT)
        .some((entry) => entry.readingId === day.entry.readingId);
      showSelectedDayVerse(selection, day.entry, null);
      if (!isPriorityReading || !serverCallsAllowed()) return;
      if (element("selectedDayVerseText").hidden) element("selectedDayVerse").dataset.pending = "true";
      try {
        const result = await getScriptureForReading(day.entry, {
          passageIndex: selectionIndex,
          retainFullPassage: false,
          persist: false
        });
        if (token !== state.selectedVerseRequestToken || state.selectedCalendarDate !== day.date) return;
        if (!result.scripture || result.scripture.available === false) {
          throw appError("Scripture provider is unavailable.", result.scripture && result.scripture.code || "ESV_UNAVAILABLE");
        }
        showSelectedDayVerse(selection, day.entry, result.scripture);
      } catch {
        if (token !== state.selectedVerseRequestToken || state.selectedCalendarDate !== day.date) return;
        showSelectedDayVerse(selection, day.entry, null,
          "The ESV verse could not be prefetched. Open the reading to retry when connected.");
      }
    } else {
      const panel = element("selectedDayVerse");
      panel.hidden = false;
      element("selectedDayVerseLink").removeAttribute("href");
      element("selectedDayVerseLink").textContent = "";
      element("selectedDayVerseText").hidden = true;
      element("selectedDayVerseNoticeDisclosure").hidden = true;
      panel.dataset.pending = "false";
    }
  }

  function renderSelectedDayVerse(day) {
    const token = ++state.selectedVerseRequestToken;
    const panel = element("selectedDayVerse");
    if (!day || !day.entry || day.entry.kind !== "chapter") {
      panel.hidden = true;
      return;
    }
    if (!hasPreparedReading(day.entry)) {
      panel.hidden = true;
      return;
    }
    if (panel.dataset.readingId !== day.entry.readingId || panel.hidden) {
      panel.dataset.readingId = day.entry.readingId;
      panel.hidden = false;
      panel.dataset.pending = "false";
      element("selectedDayVerseLink").removeAttribute("href");
      element("selectedDayVerseLink").textContent = "";
      element("selectedDayVerseText").hidden = true;
      element("selectedDayVerseNoticeDisclosure").hidden = true;
      element("selectedDayVerseStatus").textContent = "";
      setReaderStatus("calendarVerse", "");
    }
    loadSelectedDayVerse(day, token).catch(() => {});
  }

  function contentDiagnosticsArePrivateToOwner() {
    return Boolean(state.session && String(state.session.authorId || "").toLowerCase() === "dustin");
  }

  function preparationDateForEntry(entry) {
    if (!entry || !state.schedule || !state.schedule.effectiveStartDate || !Number.isInteger(entry.dayIndex)) return null;
    return dateOnlyForDay(state.schedule.effectiveStartDate, entry.dayIndex - 1);
  }

  function preparationEntryDescription(entry) {
    if (!entry) return "the next scheduled reading";
    const date = preparationDateForEntry(entry);
    return `${titleForEntry(entry)}${date ? ` on ${fullCalendarDate(date)}` : ""}`;
  }

  function conciseMissingComponents(report) {
    const missing = report && Array.isArray(report.missingComponents) ? report.missingComponents : [];
    if (!missing.length) return "one or more required study components";
    const visible = missing.slice(0, 4);
    const list = visible.length === 1
      ? visible[0]
      : visible.length === 2
        ? `${visible[0]} and ${visible[1]}`
        : `${visible.slice(0, -1).join(", ")}, and ${visible[visible.length - 1]}`;
    return missing.length > visible.length ? `${list}, plus ${missing.length - visible.length} more` : list;
  }

  function preparationNotice(readiness, service, owner) {
    const approval = service?.state === "approval_required";
    if (!approval && (!readiness || readiness.state === "green")) return null;
    const date = value => new Date(value).toLocaleDateString("en-US", {month: "short", day: "numeric", timeZone: "America/Detroit"});
    const messages = [];
    let title = "Study preparation needs attention";
    if (approval || readiness?.blocked) {
      if (approval) title = "Study preparation needs approval";
      else if (owner) title = "A preparation problem was reported";
      if (owner) messages.push(service.summary, service.action,
        approval ? "Open BibleApp Manager in Codex to review and approve the request." : "",
        Number.isFinite(Date.parse(service.updatedAt))
          ? "Status recorded " + new Date(service.updatedAt).toLocaleString("en-US", {timeZone: "America/Detroit"}) + "." : "");
      else messages.push(approval ? "An approval is needed to continue preparation." : "A preparation problem was reported.");
    }
    if (readiness) {
      if (readiness.todayMissing) messages.push("Today's study is unavailable.");
      if (readiness.todayHenryMissing) messages.push("Today's verse-by-verse commentary is unavailable.");
      if (readiness.tomorrowMissing) messages.push("Tomorrow's study is unavailable.");
      if (readiness.tomorrowHenryMissing) messages.push("Tomorrow's verse-by-verse commentary is unavailable.");
      if (readiness.heartbeatStale) {
        if (!approval) title = "Preparation hasn't run since " + date(readiness.heartbeatAt);
        messages.push("Preparation hasn't run since " + date(readiness.heartbeatAt) + ".");
      } else if (!readiness.heartbeatKnown) messages.push("Preparation heartbeat is unavailable; recent service activity cannot be confirmed.");
      if (owner) {
        if (readiness.target) messages.push(readiness.completeFutureDays + " complete future days available (devotional plus Henry layer).");
        if (readiness.devotionalMissingCount) messages.push(readiness.devotionalMissingCount + " of " + readiness.target + " studies unavailable in today's eight-day window.");
        if (readiness.henryMissingCount) messages.push("Verse-by-verse commentary missing for " + readiness.henryMissingCount + " of " + readiness.target + " readings.");
        if (readiness.fallbackCount) messages.push(readiness.fallbackCount + " readings retain full-commentary links; condensed verse layers are pending.");
        if (readiness.heartbeatKnown) messages.push("Last run " + Math.floor(readiness.heartbeatAgeHours) + " hours ago.");
        if (service && service.lastSuccessAt) messages.push("Last successful run " + date(service.lastSuccessAt) + ".");
        for (const [lane, row] of Object.entries(service && service.lanes || {})) {
          messages.push(lane.replaceAll("_", " ") + ": " + row.lastOutcome.replaceAll("_", " ") + (row.lastErrorCode ? " (" + row.lastErrorCode + ")" : "") + ".");
        }
      } else if (readiness.completeFutureDays < Math.min(4, readiness.futureTarget)) {
        messages.push(readiness.fallbackCount || readiness.henryMissingCount
          ? "Some verse commentary is unavailable; full-commentary links remain where provided."
          : "Fewer than four complete future study days are available.");
      }
    }
    return {title, message: messages.filter(Boolean).join(" "),
      state: approval ? (owner ? "approval" : "critical") : readiness.state};
  }

  function renderContentReadiness(readiness) {
    const notice = preparationNotice(readiness, state.bootstrap && state.bootstrap.preparationStatus, contentDiagnosticsArePrivateToOwner());
    setReaderStatus("preparation", notice ? notice.message : "", notice ? {
      title: notice.title, urgent: ["critical", "approval"].includes(notice.state)
    } : {});
  }

  function renderSelectedDay(day) {
    const button = element("openSelectedReading");
    element("selectedDayDate").textContent = fullCalendarDate(day.date);
    element("selectedDayTitle").textContent = day.entry ? titleForEntry(day.entry) : "No reading scheduled";
    element("selectedDayPosition").textContent = day.entry
      ? occurrencePositionLabel(day.entry, state.plan.entries.length, "selected")
      : "This date is outside the current active reading plan.";
    const completion = element("selectedDayCompletion");
    completion.replaceChildren();
    const completedAuthors = day.entry ? completionSet(day.entry.readingId) : new Set();
    state.calendarParticipants.forEach((participant, index) => {
      const row = root.document.createElement("div");
      row.className = "selected-reader-status";
      const identity = root.document.createElement("span");
      const dot = root.document.createElement("span");
      const complete = completedAuthors.has(participant.authorId);
      dot.className = `participant-dot participant-color-${index}`;
      dot.dataset.complete = complete ? "true" : "false";
      dot.setAttribute("aria-hidden", "true");
      identity.append(dot, root.document.createTextNode(participant.displayName));
      const status = root.document.createElement("strong");
      status.textContent = day.entry ? complete ? "Completed" : "Not completed" : "No reading";
      row.append(identity, status);
      completion.appendChild(row);
    });
    const prepared = hasPreparedReading(day.entry);
    const canOpen = Boolean(day.entry && day.accessible && prepared);
    button.disabled = !canOpen;
    button.dataset.readingId = canOpen ? day.entry.readingId : "";
    button.textContent = canOpen
      ? `Open ${shortOpenDate(day.date)} reading`
      : day.entry && !day.accessible
        ? `Reading unavailable on ${shortOpenDate(day.date)}`
        : day.entry
          ? `Study preparation pending for ${shortOpenDate(day.date)}`
          : `No reading on ${shortOpenDate(day.date)}`;
    if (canOpen) button.setAttribute("aria-label", `Open ${fullCalendarDate(day.date)} reading: ${titleForEntry(day.entry)}`);
    else if (day.entry && day.accessible && !prepared) {
      button.setAttribute("aria-label", `${fullCalendarDate(day.date)} reading: ${titleForEntry(day.entry)}. Study preparation pending.`);
    } else button.removeAttribute("aria-label");
    renderSelectedDayVerse(day);
  }

  function renderCalendar() {
    if (!state.plan || !state.config) return;
    renderContentReadiness(currentContentReadiness());
    if (!state.calendarMonthDate) {
      const today = datePartsInTimeZone(new Date(), state.config.timezone);
      state.calendarMonthDate = dateOnlyFromParts({...today, day: 1});
    }
    state.completedReadingIds = deriveCurrentReaderCompletion();
    const calendar = buildMonthCalendar(state.plan, state.config, new Date(), state.completedReadingIds, state.calendarMonthDate);
    state.calendarWindow = calendar;
    state.calendarMonthDate = calendar.monthStart;
    element("calendarMonthHeading").textContent = monthHeading(calendar.monthStart);
    element("previousMonth").setAttribute("aria-label", `Show ${monthHeading(shiftMonth(calendar.monthStart, -1))}`);
    element("nextMonth").setAttribute("aria-label", `Show ${monthHeading(shiftMonth(calendar.monthStart, 1))}`);
    element("calendarSummary").textContent = "Select a date to see its reading and whether Dustin and Shane have completed it.";

    const selectionInMonth = calendar.days.find((day) => day.inCurrentMonth && day.date === state.selectedCalendarDate);
    if (!selectionInMonth) {
      const today = calendar.days.find((day) => day.inCurrentMonth && day.isToday);
      const scheduled = calendar.days.find((day) => day.inCurrentMonth && day.entry);
      state.selectedCalendarDate = (today || scheduled || calendar.days.find((day) => day.inCurrentMonth)).date;
    }
    const weeks = element("calendarWeeks");
    weeks.replaceChildren();
    calendar.weeks.forEach((days) => {
      const row = root.document.createElement("div");
      row.className = "calendar-week";
      days.forEach((day) => {
        const button = root.document.createElement("button");
        button.type = "button";
        button.className = "calendar-day";
        button.dataset.status = day.status;
        button.dataset.date = day.date;
        button.dataset.today = day.isToday ? "true" : "false";
        button.dataset.currentMonth = day.inCurrentMonth ? "true" : "false";
        button.dataset.hasReading = day.entry ? "true" : "false";
        button.dataset.prepared = hasPreparedReading(day.entry) ? "true" : "false";
        button.dataset.selected = day.date === state.selectedCalendarDate ? "true" : "false";
        button.disabled = !day.inCurrentMonth;
        button.setAttribute("aria-pressed", day.date === state.selectedCalendarDate ? "true" : "false");

        const number = root.document.createElement("span");
        number.className = "calendar-day-number";
        number.textContent = String(parseDateOnly(day.date).day);
        const dots = root.document.createElement("span");
        dots.className = "calendar-day-dots";
        const completedAuthors = day.entry ? completionSet(day.entry.readingId) : new Set();
        state.calendarParticipants.forEach((participant, index) => {
          const dot = root.document.createElement("span");
          dot.className = `participant-dot participant-color-${index}`;
          dot.dataset.complete = completedAuthors.has(participant.authorId) ? "true" : "false";
          dot.setAttribute("aria-hidden", "true");
          dots.appendChild(dot);
        });
        button.append(number, dots);

        const prepared = hasPreparedReading(day.entry);
        const descriptors = day.entry
          ? [fullCalendarDate(day.date), day.shortTitle,
            !day.accessible ? "Reading locked" : prepared ? "Study prepared" : "Study preparation pending"]
          : [fullCalendarDate(day.date), "No scheduled reading"];
        state.calendarParticipants.forEach((participant) => {
          descriptors.push(`${participant.displayName}: ${completedAuthors.has(participant.authorId) ? "completed" : "not completed"}`);
        });
        if (day.isToday) descriptors.push("Today");
        button.setAttribute("aria-label", descriptors.join(". "));
        if (day.inCurrentMonth) button.addEventListener("click", () => selectCalendarDate(day.date));
        row.appendChild(button);
      });
      weeks.appendChild(row);
    });
    renderCalendarLegend();
    renderSelectedDay(calendar.days.find((day) => day.date === state.selectedCalendarDate));
  }

  async function localCompletionForReadings(readingIds) {
    const [savedCompletion, snapshots, outbox] = await Promise.all([
      state.store.getAll("calendarCompletion"),
      state.store.getAll("commentSnapshot"),
      state.store.getAll("commentOutbox")
    ]);
    const currentSnapshots = snapshots.filter((item) => !item.planVersion || item.planVersion === state.plan.planVersion);
    const currentOutbox = outbox.filter((item) => !item.planVersion || item.planVersion === state.plan.planVersion);
    const allowedParticipants = new Set(state.calendarParticipants.map((participant) => participant.authorId));
    const completionByReadingId = new Map(readingIds.map((readingId) => [readingId, new Set()]));
    savedCompletion
      .filter((item) => item.planVersion === state.plan.planVersion && completionByReadingId.has(item.readingId))
      .forEach((item) => {
        const authors = completionByReadingId.get(item.readingId);
        if (item.completionByAuthorId && typeof item.completionByAuthorId === "object") {
          allowedParticipants.forEach((authorId) => {
            if (item.completionByAuthorId[authorId] === true) authors.add(authorId);
          });
        } else if (allowedParticipants.has(item.authorId) && item.completed) {
          authors.add(item.authorId);
        }
      });
    const pendingReadingIds = new Set(currentOutbox.map((item) => item.readingId));
    pendingReadingIds.forEach((readingId) => {
      if (!completionByReadingId.has(readingId)) return;
      const authors = completionByReadingId.get(readingId);
      if (readingHasActiveComment(currentSnapshots, currentOutbox, state.session.authorId, readingId)) authors.add(state.session.authorId);
      else authors.delete(state.session.authorId);
    });
    return {completionByReadingId, snapshots: currentSnapshots, outbox: currentOutbox};
  }

  async function persistCalendarCompletion(readingIds, completionByReadingId) {
    const syncedAt = new Date().toISOString();
    for (const readingId of readingIds) {
      const authors = completionByReadingId.get(readingId) || new Set();
      await state.store.put("calendarCompletion", {
        readingId,
        planVersion: state.plan.planVersion,
        completionByAuthorId: Object.fromEntries(
          state.calendarParticipants.map((participant) => [participant.authorId, authors.has(participant.authorId)])
        ),
        syncedAt
      });
    }
  }

  async function hydrateCalendarCompletion() {
    const ids = state.plan.entries.map((entry) => entry.readingId);
    const local = await localCompletionForReadings(ids);
    state.completionByReadingId = local.completionByReadingId;
    state.completedReadingIds = deriveCurrentReaderCompletion();
    renderCalendar();
  }

  async function syncCalendarCompletion() {
    if (!state.plan || !state.session || !state.calendarWindow) return;
    const access = await recoverServerAccess();
    if (access === null) return;
    if (!access) {
      await hydrateCalendarCompletion();
      return;
    }
    if (state.calendarSyncPromise) return state.calendarSyncPromise;
    const run = async () => {
      const button = element("refreshCalendar");
      button.disabled = true;
      const readingIds = Array.from(new Set(
        state.calendarWindow.days.filter((day) => day.entry).map((day) => day.entry.readingId)
      ));
      if (!readingIds.length) {
        setReaderStatus("calendar", "");
        button.disabled = false;
        return;
      }
      try {
        const activity = await state.adapter.listCommentActivity(readingIds);
        if (!activity || activity.planVersion !== state.plan.planVersion ||
            !Array.isArray(activity.participants) || !activity.completedByReadingId || typeof activity.completedByReadingId !== "object") {
          throw appError("Comment activity did not match the active plan.", "COMMENT_ACTIVITY_INVALID");
        }
        const allowed = new Set(readingIds);
        const expectedParticipants = state.calendarParticipants.map((participant) => participant.authorId);
        const returnedParticipants = activity.participants.map((participant) => participant && participant.authorId);
        if (JSON.stringify(returnedParticipants) !== JSON.stringify(expectedParticipants)) {
          throw appError("Comment activity returned an unexpected reader list.", "COMMENT_ACTIVITY_INVALID");
        }
        const completionByReadingId = new Map(state.completionByReadingId);
        readingIds.forEach((readingId) => {
          const authors = activity.completedByReadingId[readingId];
          if (!Array.isArray(authors) || authors.some((authorId) => !expectedParticipants.includes(authorId))) {
            throw appError("Comment activity contained an invalid reader.", "COMMENT_ACTIVITY_INVALID");
          }
          completionByReadingId.set(readingId, new Set(authors));
        });
        const local = await localCompletionForReadings(readingIds);
        const pendingByReading = new Set(local.outbox.map((item) => item.readingId));
        pendingByReading.forEach((readingId) => {
          if (!allowed.has(readingId)) return;
          const localAuthors = local.completionByReadingId.get(readingId) || new Set();
          const authors = completionByReadingId.get(readingId);
          if (localAuthors.has(state.session.authorId)) authors.add(state.session.authorId);
          else authors.delete(state.session.authorId);
        });
        state.completionByReadingId = completionByReadingId;
        state.completedReadingIds = deriveCurrentReaderCompletion();
        await persistCalendarCompletion(readingIds, completionByReadingId);
        renderCalendar();
        markStartupMilestone("freshDataSynchronized");
        setReaderStatus("calendar", "");
      } catch (error) {
        if (explicitAccessFailure(error)) {
          state.serverAccessConfirmed = false;
          handleFatalError(error);
          return;
        }
        await hydrateCalendarCompletion();
        setReaderStatus("calendar", retainedCalendarFailureStatus(error), {title: "Couldn’t sync calendar progress"});
      } finally {
        button.disabled = false;
      }
    };
    const promise = run();
    state.calendarSyncPromise = promise;
    try {
      return await promise;
    } finally {
      if (state.calendarSyncPromise === promise) state.calendarSyncPromise = null;
    }
  }

  function pageLabel(index) {
    if (index === 0) return "Orientation";
    if (index === 1) return state.currentEntry && state.currentEntry.kind === "book_intro" ? "Book introduction" : "Scripture";
    return "Commentary";
  }

  function setReadingPage(pageIndex, options) {
    const nextPage = Math.max(0, Math.min(2, Number(pageIndex) || 0));
    state.currentPage = nextPage;
    [0, 1, 2].forEach((index) => {
      const panel = element(index === 0 ? "readingPageIntro" : index === 1 ? "readingPageText" : "readingPageCommentary");
      panel.hidden = index !== nextPage;
      const step = element(`pageStep${index}`);
      if (index === nextPage) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
    element("pagePosition").textContent = `Page ${nextPage + 1} of 3 · ${pageLabel(nextPage)}`;
    element("previousPage").disabled = nextPage === 0;
    element("nextPage").hidden = nextPage === 2;
    element("finishReading").hidden = nextPage !== 2;
    element("extendedStudy").hidden = nextPage !== 2;
    const historicalContextPanel = element("historicalContextPanel");
    historicalContextPanel.hidden = nextPage !== 0 || historicalContextPanel.dataset.available !== "true";
    const historicalContextPreview = element("historicalContextPreviewDisclosure");
    historicalContextPreview.hidden = nextPage !== 0 || historicalContextPreview.dataset.available !== "true";
    if (nextPage !== 2) {
      element("extendedStudy").querySelectorAll("details").forEach((disclosure) => {
        disclosure.open = false;
      });
    }
    if (nextPage !== 0) {
      element("historicalContextDisclosure").open = false;
      element("historicalContextSourceDisclosure").open = false;
      element("historicalContextPreviewDisclosure").open = false;
    }
    element("discussionPageContext").textContent = `${pageLabel(nextPage)} · comments for this day`;
    if (!options || options.focus !== false) {
      const heading = element(nextPage === 0
        ? "overviewHeading"
        : nextPage === 1
          ? state.currentEntry && state.currentEntry.kind === "book_intro" ? "bookIntroductionHeading" : "scriptureHeading"
          : "commentarySummaryHeading");
      const progress = element("readingProgress");
      const appHeader = root.document.querySelector(".app-header");
      const currentScroll = Number(root.scrollY || root.pageYOffset || 0);
      const visibleHeaderBottom = appHeader ? Math.max(0, appHeader.getBoundingClientRect().bottom) : 0;
      const targetTop = currentScroll + progress.getBoundingClientRect().top - visibleHeaderBottom - 8;
      if (root.scrollTo) root.scrollTo({top: Math.max(0, targetTop), behavior: "auto"});
      heading.focus({preventScroll: true});
    }
  }

  function refreshCurrentCalendarDate() {
    if (!state.plan || !state.config) return false;
    const now = new Date();
    const todayDate = calendarDateInTimeZone(now, state.config.timezone);
    if (state.activeCalendarDate === todayDate) return false;
    state.activeCalendarDate = todayDate;
    state.schedule = calculateSchedule(state.plan, state.config, now);
    const todayParts = parseDateOnly(todayDate);
    state.calendarMonthDate = dateOnlyFromParts({...todayParts, day: 1});
    state.selectedCalendarDate = todayDate;
    state.selectedVerseRequestToken += 1;
    syncScriptureMemoryWindow();
    return true;
  }

  function showHome(options) {
    state.readingLoadToken += 1;
    root.clearTimeout(draftSaveTimer);
    state.view = "home";
    commentaryRefresh.clear();
    state.currentEntry = null;
    state.currentLibraryResource = null;
    state.scriptureRequestToken += 1;
    state.commentSyncToken += 1;
    state.currentScripture = null;
    state.currentVerseCommentary = null;
    state.currentHenrySourceLink = null;
    element("commentBody").value = "";
    element("commentList").replaceChildren();
    notifyHighlightEnhancer();
    element("readingView").hidden = true;
    element("homeView").hidden = false;
    element("skipLink").href = "#selectedDayTitle";
    element("skipLink").textContent = "Skip to today’s reading";
    setBanner("");
    const calendarDateChanged = refreshCurrentCalendarDate();
    // A library-opened occurrence can be outside the normal calendar window. Returning
    // Home must restore the ordinary schedule even when the Detroit civil date did not change.
    if (!calendarDateChanged) state.schedule = calculateSchedule(state.plan, state.config, new Date());
    renderCalendar();
    if (!options || options.sync !== false) {
      resumeOnlineWork();
    }
    if (root.scrollTo) root.scrollTo({top: 0, behavior: "auto"});
    if (!options || options.focus !== false) element("selectedDayTitle").focus({preventScroll: true});
  }

  async function openReading(readingId, options) {
    state.view = "reading";
    setReaderStatus("calendarVerse", "");
    element("homeView").hidden = true;
    element("readingView").hidden = false;
    element("skipLink").href = "#overviewHeading";
    element("skipLink").textContent = "Skip to the reading";
    setReadingPage(0, {focus: false});
    if (root.scrollTo) root.scrollTo({top: 0, behavior: "auto"});
    const loading = loadReading(readingId, {
      testingOverride: Boolean(options && options.testingOverride),
      libraryMode: Boolean(options && options.libraryMode),
      libraryResource: options && options.libraryResource || null
    });
    element("readingTitle").focus({preventScroll: true});
    await loading;
  }

  function renderReadingShell(schedule, options) {
    const entry = schedule.selectedEntry;
    state.currentEntry = entry;
    state.readingUnavailableId = null;
    commentaryRefresh.select(!schedule.locked && hasPreparedReading(entry) ? entry.readingId : null);
    state.currentLibraryResource = schedule.libraryMode && options && options.libraryResource || null;
    state.currentScripture = null;
    state.currentVerseCommentary = null;
    state.currentHenrySourceLink = null;
    root.clearTimeout(draftSaveTimer);
    commentComposerEdited = false;
    element("commentBody").value = "";
    element("commentList").replaceChildren();
    clearReadingStudyDisplay();
    setReaderStatus("discussion", "");
    setReadingDiscussionAvailable(false);
    notifyHighlightEnhancer();
    element("readingDate").textContent = formatReadingDate(schedule.readingDate);
    element("readingPosition").textContent = schedule.libraryMode
      ? libraryPositionLabel(entry, state.currentLibraryResource, state.plan.entries.length)
      : occurrencePositionLabel(entry, state.plan.entries.length, "reading");
    const passageCount = Array.isArray(entry.passages) ? entry.passages.length : 1;
    element("readingKind").textContent = entry.kind === "book_intro"
      ? "Book introduction day"
      : `${passageCount} ${passageCount === 1 ? "chapter" : "chapters"} · one daily discussion`;
    element("readingTitle").textContent = titleForEntry(entry);
    element("readingRationale").textContent = entry.orderingRationale;
    element("pageStep1Label").textContent = entry.kind === "book_intro" ? "Book intro" : "Scripture";
    element("bookIntroductionSection").hidden = entry.kind !== "book_intro";
    element("scriptureSection").hidden = entry.kind !== "chapter";
    setReadingPage(0, {focus: false});

    if (schedule.locked) {
      state.currentVerseCommentary = null;
      state.currentHenrySourceLink = null;
      setBanner("This future reading is locked by the shared plan configuration.", "info");
    } else if (schedule.libraryMode) {
      setBanner("");
    } else if (schedule.usingTestingOverride) {
      setBanner("Development override is active. The shared calendar has not been changed.", "info");
    } else if (schedule.status === "before_start") {
      setBanner("The shared plan has not started yet.", "info");
    } else if (schedule.status === "pilot_complete") {
      setBanner("The currently published bridge is complete. A later reading is not active yet.", "info");
    } else {
      setBanner("");
    }
  }

  async function loadReading(requestedReadingId, options) {
    const libraryMode = Boolean(options && options.libraryMode);
    const schedule = libraryMode
      ? calculateLibrarySchedule(state.plan, state.config, new Date(), requestedReadingId, state.preparedReadingIds)
      : calculateSchedule(state.plan, state.config, new Date(), requestedReadingId, options);
    state.schedule = schedule;
    state.readingLoadToken += 1;
    const context = captureReadingView(schedule.selectedEntry.readingId);
    renderReadingShell(schedule, options);
    clearHistoricalContextPanel();
    if (schedule.locked) {
      state.verseOfTheDay = null;
      prepareVerseOfTheDay();
      return;
    }
    const entry = schedule.selectedEntry;
    if (libraryMode && !hasPreparedReading(entry)) {
      throw appError("That library study is not prepared.", "CONTENT_MISMATCH");
    }
    if (!hasPreparedReading(entry)) {
      state.verseOfTheDay = null;
      prepareVerseOfTheDay();
      setBanner("This scheduled study is still being prepared.", "info");
      return;
    }
    let result;
    try {
      await readingStep("cached-discussion", () => loadCachedDiscussion(entry.readingId, context));
      if (!readingViewIsCurrent(context)) return;
      await readingStep("draft-restore", () => loadDraft(entry.readingId, context));
      if (!readingViewIsCurrent(context)) return;
      result = await readingStep("payload-validation", () => readingPayloadWithCache(entry.readingId));
    } catch (error) {
      if (handleCurrentRequestDenial(error, context, "reading-open")) return;
      if (!readingViewIsCurrent(context)) return;
      if (!recoverableContentFailure(error)) throw error;
      if (state.currentEntry && state.currentEntry.readingId === entry.readingId) renderReadingUnavailable(entry, error);
      return;
    }
    const payload = result.payload;
    if (!readingViewIsCurrent(context)) return;
    const commentary = payload.commentary || payload.metadata;
    if (!commentary || commentary.readingId !== entry.readingId) {
      throw appError("Private commentary did not match the selected reading.", "CONTENT_MISMATCH");
    }
    try { renderCommentary(commentary, payload.sources || state.sources || []); }
    catch (error) { throw tagReaderFailure(error, "render-study"); }
    setReadingDiscussionAvailable(true);
    if (entry.kind === "chapter") {
      const passageIndex = libraryMode && state.currentLibraryResource &&
        Number.isInteger(state.currentLibraryResource.passageIndex)
        ? state.currentLibraryResource.passageIndex : undefined;
      loadScripture(entry, {passageIndex}).catch(() => {});
    }
    await readingStep("cache-inspector", () => updateCacheInspector());
    if (!readingViewIsCurrent(context)) return;
    if (result.source === "cache") retryOpenReadingSync().catch(() => {});
    refreshComments({background: true, readingId: entry.readingId}).catch(() => {});
  }

  function setReadingDiscussionAvailable(available) {
    for (const id of ["submitComment", "refreshComments"]) {
      const control = element(id);
      if (control) control.disabled = !available;
    }
  }

  function readingViewIsCurrent(context) {
    return Boolean(context && state.view === "reading" && state.currentEntry &&
      state.currentEntry.readingId === context.readingId && state.readingLoadToken === context.token &&
      readerSessionIsCurrent(context));
  }

  function captureReadingView(readingId) {
    return {readingId, token: state.readingLoadToken, authorId: state.session && state.session.authorId,
      sessionEpoch: state.readerSessionEpoch, readerCode: state.readerCode,
      adapter: state.adapter, store: state.store, planVersion: state.plan && state.plan.planVersion,
      cacheContext: privateCacheContext()};
  }

  function readerSessionIsCurrent(context) {
    return Boolean(requestSessionIsCurrent(context) && state.store === context.store && state.plan &&
      state.plan.planVersion === context.planVersion);
  }

  function requestSessionIsCurrent(context) {
    // Access denial belongs to the credential/backend that issued the request,
    // regardless of a later reading, Home view or plan/load generation.
    return Boolean(context && state.session && state.session.authorId === context.authorId &&
      state.readerSessionEpoch === context.sessionEpoch && state.readerCode === context.readerCode &&
      state.adapter === context.adapter && privateCacheContext() === context.cacheContext);
  }

  function handleCurrentRequestDenial(error, context, phase) {
    if (!explicitAccessFailure(error) || !requestSessionIsCurrent(context)) return false;
    state.serverAccessConfirmed = false;
    handleFatalError(error, phase);
    return true;
  }

  function renderReadingUnavailable(entry, error) {
    state.readingUnavailableId = entry.readingId;
    clearReadingStudyDisplay();
    element("reviewBadge").textContent = "Study unavailable";
    setReadingDiscussionAvailable(false);
    commentaryRefresh.unavailable(entry.readingId, safeFatalErrorCode(error));
  }

  function clearReadingStudyDisplay() {
    state.scriptureRequestToken += 1;
    state.activeScripturePassageIndex = null;
    state.currentVerseCommentary = null;
    state.currentHenrySourceLink = null;
    state.verseOfTheDay = null;
    for (const id of ["overviewContent", "commentarySummary", "practicalTakeaway", "comprehensiveSynthesis",
      "bookIntroductionContent", "scriptureContent", "verseOfDayText"]) {
      const node = element(id);
      if (node) {
        node.replaceChildren();
        node.dataset.pending = "false";
      }
    }
    for (const id of ["overviewSources", "mainSourceNotes", "deepSourceNotes", "bookIntroductionSources", "coverageDetails",
      "bookCommentaryBlurb", "bookCommentaryReference", "bookCommentaryScope", "verseCommentaryBlurb", "verseCommentarySourceAtoms"]) {
      const node = element(id);
      if (node) node.replaceChildren();
    }
    for (const id of ["mainSourceDisclosure", "deepSourceDisclosure", "sourceAuditDisclosure", "bookCommentaryResource", "verseCommentarySource", "verseOfDaySection"]) {
      const node = element(id);
      if (node) node.hidden = true;
    }
    clearHistoricalContextPanel();
    element("scriptureHeading").textContent = "Scripture";
    element("scripturePassageTabs").replaceChildren();
    element("scripturePassageControls").hidden = true;
    element("openEsvLink").removeAttribute("href");
    setReaderStatus("scripture", "");
    setReaderStatus("selectedVerse", "");
    state.currentScripture = null;
    notifyHighlightEnhancer();
  }

  function retryOpenReadingSync() {
    const entry = state.view === "reading" && state.currentEntry && hasPreparedReading(state.currentEntry)
      ? state.currentEntry
      : null;
    if (!entry) return Promise.resolve({state: "not_open"});
    commentaryRefresh.select(entry.readingId);
    return commentaryRefresh.request();
  }

  async function warmPriorityWindow() {
    if (!serverCallsAllowed() || !state.plan || !state.schedule) return;
    if (state.priorityPrefetchPromise) return state.priorityPrefetchPromise;
    const run = async () => {
      const entries = syncScriptureMemoryWindow().filter(hasPreparedReading);
      if (!entries.length) return;
      for (const entry of entries) {
        await cachedPrivatePayload(entry.readingId);
      }
      try {
        // Cached bytes paint immediately, but today and tomorrow are always revalidated
        // after authorization so a private-content revision cannot remain hidden behind the offline retention window.
        const readingIds = entries.map((entry) => entry.readingId);
        const request = privatePayloadRequests.begin(readingIds);
        const batch = await state.adapter.getReadingPayloads(readingIds);
        if (!batch || batch.planVersion !== state.plan.planVersion ||
            !batch.payloads || typeof batch.payloads !== "object") {
          throw appError("Priority reading batch did not match the active plan.", "CONTENT_MISMATCH");
        }
        for (const entry of entries) {
          const payload = batch.payloads[entry.readingId];
          const commentary = payload && (payload.commentary || payload.metadata);
          if (!commentary || commentary.readingId !== entry.readingId) {
            throw appError("Priority reading batch contained mismatched content.", "CONTENT_MISMATCH");
          }
          await persistPrivatePayload(entry.readingId, payload, request);
        }
      } catch {
        // The cached priority payload and normal reading loader remain available offline.
      }
      await Promise.allSettled(entries.map(async (entry) => {
        const comments = await state.adapter.listComments(entry.readingId);
        await replaceCommentSnapshots(entry.readingId, comments);
      }));
      await Promise.allSettled(entries
        .filter((entry) => entry.kind === "chapter")
        .map(async (entry) => {
          const payload = state.privatePayloadByReadingId.get(entry.readingId);
          const selection = selectedDayVerseSelection(payload, entry);
          const prefetchIndex = scripturePrefetchPassageIndex(entry, state.plan.bookMetrics, state.policy);
          await getScriptureForReading(entry, {passageIndex: prefetchIndex});
          const selectionIndex = scripturePassageIndexForSelection(entry, selection);
          if (prefetchIndex !== null && selectionIndex !== null && selectionIndex !== prefetchIndex) {
            await getScriptureForReading(entry, {
              passageIndex: selectionIndex,
              retainFullPassage: false,
              persist: false
            });
          }
          return null;
        }));
      const selectedDay = state.calendarWindow && state.calendarWindow.days
        .find((day) => day.date === state.selectedCalendarDate);
      if (state.view === "home" && selectedDay) renderSelectedDayVerse(selectedDay);
      await updateCacheInspector();
    };
    const promise = run();
    state.priorityPrefetchPromise = promise;
    try {
      return await promise;
    } finally {
      if (state.priorityPrefetchPromise === promise) state.priorityPrefetchPromise = null;
    }
  }

  async function prefetchOfflineWindow() {
    if (!state.plan || !state.config) return;
    const context = captureReadingView(null);
    const startedAt = Date.now();
    const effectiveDate = calendarDateInTimeZone(startedAt, state.config.timezone);
    const target = Math.min(8, Math.max(1, Number(state.config.offlineReadingWindowDays) || 1));
    const entries = state.plan.entries;
    const calendarIndex = Math.min(entries.length - 1, Math.max(0, state.schedule.calendarDayIndex - 1));
    let startIndex = calendarIndex;
    let endIndex = Math.min(entries.length, startIndex + target);
    if (endIndex - startIndex < target) startIndex = Math.max(0, endIndex - target);
    const windowEntries = entries.slice(startIndex, endIndex);
    const preparedEntries = windowEntries.filter(hasPreparedReading);
    let authenticatedPayloadWindow = false;
    let contentCount = 0;
    let scriptureCount = 0;
    let scriptureEligible = 0;
    const payloadByReadingId = new Map();

    for (const entry of preparedEntries) {
      const payload = await cachedPrivatePayload(entry.readingId);
      if (payload) {
        contentCount += 1;
        payloadByReadingId.set(entry.readingId, payload);
      }
    }

    if (preparedEntries.length && serverCallsAllowed()) {
      try {
        // The retained pack is a fast offline fallback, not an authority for whether
        // a study is current. Revalidate the whole current-plus-seven window after
        // authorization so a newly reviewed synthesis or Henry runtime replaces an
        // older cached placeholder without waiting for its retention age to expire.
        const readingIds = preparedEntries.map((entry) => entry.readingId);
        // A slow or failed pack must not displace an in-flight priority or open-reading refresh.
        const request = privatePayloadRequests.begin(readingIds, {supersedeOnStart: false});
        const batch = await state.adapter.getReadingPayloads(readingIds);
        if (!batch || batch.planVersion !== state.plan.planVersion ||
            !batch.payloads || typeof batch.payloads !== "object") {
          throw appError("Offline reading batch did not match the active plan.", "CONTENT_MISMATCH");
        }
        contentCount = 0;
        let acceptedCompleteBatch = true;
        for (const entry of preparedEntries) {
          const payload = batch.payloads[entry.readingId];
          const commentary = payload && (payload.commentary || payload.metadata);
          if (!commentary || commentary.readingId !== entry.readingId) {
            throw appError("Offline reading batch contained mismatched content.", "CONTENT_MISMATCH");
          }
          const accepted = await persistPrivatePayload(entry.readingId, payload, request);
          acceptedCompleteBatch = acceptedCompleteBatch && accepted;
          const current = accepted ? payload : state.privatePayloadByReadingId.get(entry.readingId);
          if (current) { payloadByReadingId.set(entry.readingId, current); contentCount += 1; }
        }
        // Only this complete authenticated batch may drive the preparation
        // warning. The priority warmer intentionally contains today and
        // tomorrow only, and a retained cache is an offline display fallback,
        // not publication-readiness authority.
        authenticatedPayloadWindow = acceptedCompleteBatch;
      } catch {
        // A stale or partial retained pack is still available for offline reading,
        // but it cannot establish the live preparation horizon.
      }
    }

    if (authenticatedPayloadWindow && readerSessionIsCurrent(context)) {
      state.verifiedPreparation = {planVersion: context.planVersion, sessionEpoch: context.sessionEpoch,
        startedAt, effectiveDate, payloads: payloadByReadingId};
      renderContentReadiness(currentContentReadiness());
    }
    let scriptureRestrictedReadings = 0;
    const scriptureEntries = preparedEntries.filter((entry) => entry.kind === "chapter");
    scriptureEligible = scriptureEntries.reduce((total, entry) => total +
      scriptureRetentionTargetCount(entry, state.plan.bookMetrics, state.policy), 0);
    for (const entry of scriptureEntries.slice().reverse()) {
      const partitioned = readingRequiresPartitionedScripture(entry, state.plan.bookMetrics, state.policy);
      if (partitioned) scriptureRestrictedReadings += 1;
      const passageIndex = scripturePrefetchPassageIndex(entry, state.plan.bookMetrics, state.policy);
      try {
        let scripture = await cachedScripture(entry, passageIndex);
        if (!scripture && serverCallsAllowed()) {
          scripture = (await getScriptureForReading(entry, {passageIndex})).scripture;
        }
      } catch {
        // A chapter may be unavailable or ineligible under the provider's per-book limit.
      }
    }
    if (state.policy.offlinePersistenceAllowed) {
      const windowIds = new Set(scriptureEntries.map((entry) => entry.readingId));
      const now = Date.now();
      const retainedKeys = new Set((await state.store.getAll("scriptureCache")).filter((record) =>
        windowIds.has(record.readingId) && record.policyVersion === state.policy.policyVersion &&
        !root.DBRProviderPolicy.isExpired(record, state.policy, now)
      ).map((record) => record.cacheKey));
      scriptureCount = scriptureEntries.reduce((total, entry) => {
        const targetIndices = readingRequiresPartitionedScripture(entry, state.plan.bookMetrics, state.policy)
          ? [0]
          : scriptureDisplaySegments(entry, state.plan.bookMetrics, state.policy).map((_, index) => index);
        return total + targetIndices.filter((index) => retainedKeys.has(`ESV:${entry.readingId}:${index}`)).length;
      }, 0);
    }

    const scriptureStatus = state.policy.offlinePersistenceAllowed
      ? `${scriptureCount}/${scriptureEligible} priority passage${scriptureEligible === 1 ? "" : "s"} retained within ESV limits` +
        (scriptureRestrictedReadings ? ` · ${scriptureRestrictedReadings} multi-chapter reading${scriptureRestrictedReadings === 1 ? "" : "s"} keep the first chapter ready and stream later chapters` : "")
      : "ESV text stays network-only by provider policy";
    const offlineStatus = element("offlinePackStatus");
    offlineStatus.dataset.state = contentCount === windowEntries.length && scriptureCount === scriptureEligible
      ? "ready"
      : "warning";
    offlineStatus.textContent = `${contentCount}/${windowEntries.length} reading records downloaded · ` +
      scriptureStatus;
    await updateCacheInspector();
  }

  function scheduleOfflinePrefetch() {
    if (state.prefetchScheduled || !serverCallsAllowed()) return;
    state.prefetchScheduled = true;
    const run = () => {
      state.prefetchScheduled = false;
      prefetchOfflineWindow().catch(() => {});
    };
    if (typeof root.requestIdleCallback === "function") {
      root.requestIdleCallback(run, {timeout: 6000});
    } else {
      root.setTimeout(run, 4000);
    }
  }

  let commentComposerEdited = false;

  async function loadDraft(readingId, context) {
    const draftKey = `comment:${readingId}`;
    const record = await state.store.get("commentDrafts", draftKey);
    if (!readingViewIsCurrent(context) || commentComposerEdited) return;
    const body = normalizedDraftBody(record);
    if (record && typeof record.body !== "string") await state.store.delete("commentDrafts", draftKey);
    if (!readingViewIsCurrent(context) || commentComposerEdited) return;
    element("commentBody").value = body;
  }

  function normalizedDraftBody(record) {
    return record && typeof record.body === "string" ? record.body : "";
  }

  let draftSaveTimer = null;
  function scheduleDraftSave() {
    commentComposerEdited = true;
    root.clearTimeout(draftSaveTimer);
    const context = captureReadingView(state.currentEntry && state.currentEntry.readingId);
    const body = element("commentBody").value;
    draftSaveTimer = root.setTimeout(async () => {
      if (!readingViewIsCurrent(context)) return;
      const draftKey = `comment:${context.readingId}`;
      if (body) {
        await context.store.put("commentDrafts", {draftKey, readingId: context.readingId, body, updatedAt: new Date().toISOString()});
      } else {
        await context.store.delete("commentDrafts", draftKey);
      }
      await updateCacheInspector();
    }, 250);
  }

  function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Time unavailable";
    return new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"}).format(date);
  }

  function commentCard(comment, pending) {
    const card = root.document.createElement("article");
    card.className = "comment-card";
    card.dataset.pending = pending ? "true" : "false";
    if (!pending) card.dataset.commentId = comment.commentId;
    const meta = root.document.createElement("div");
    meta.className = "comment-meta";
    const author = root.document.createElement("strong");
    author.textContent = pending ? `${state.session.displayName} · pending` : comment.displayName;
    const time = root.document.createElement("span");
    time.textContent = pending ? "Stored on this device" : `${formatTimestamp(comment.updatedAt)} · rev ${comment.revision}`;
    meta.append(author, time);
    const body = root.document.createElement("p");
    body.className = "comment-body";
    body.textContent = pending && comment.eventType === "delete" ? "Pending deletion" : (comment.body || "");
    card.append(meta, body);

    if (!pending && comment.authorId === state.session.authorId) {
      const actions = root.document.createElement("div");
      actions.className = "comment-actions";
      const edit = root.document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit comment by ${comment.displayName}`);
      edit.addEventListener("click", () => beginInlineEdit(comment, card, body, actions));
      const remove = root.document.createElement("button");
      remove.type = "button";
      remove.textContent = "Retract";
      remove.setAttribute("aria-label", `Retract comment by ${comment.displayName}`);
      remove.addEventListener("click", () => beginRetraction(comment, actions));
      actions.append(edit, remove);
      card.appendChild(actions);
    }
    return card;
  }

  function cancelCommentAction() {
    refreshComments().catch(() => setReaderStatus("discussion", "Could not restore the discussion view"));
  }

  function beginInlineEdit(comment, card, body, actions) {
    const editor = root.document.createElement("textarea");
    editor.className = "comment-editor";
    editor.rows = 5;
    editor.maxLength = 8000;
    editor.value = comment.body || "";
    editor.setAttribute("aria-label", `Edit comment by ${comment.displayName}`);
    body.replaceWith(editor);

    const save = root.document.createElement("button");
    save.type = "button";
    save.textContent = "Save edit";
    save.addEventListener("click", async () => {
      const revised = editor.value.trim();
      if (!revised) {
        setReaderStatus("discussion", "A comment cannot be empty");
        editor.focus();
        return;
      }
      save.disabled = true;
      await editComment(comment, revised, card);
    });
    const cancel = root.document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      delete card.dataset.editing;
      cancelCommentAction();
    });
    actions.replaceChildren(save, cancel);
    card.dataset.editing = "true";
    editor.focus();
  }

  function beginRetraction(comment, actions) {
    const message = root.document.createElement("span");
    message.className = "comment-action-prompt";
    message.textContent = "Retract this comment? Revision history will remain on the server.";
    const confirm = root.document.createElement("button");
    confirm.type = "button";
    confirm.className = "danger-button";
    confirm.textContent = "Confirm retract";
    confirm.addEventListener("click", async () => {
      confirm.disabled = true;
      await deleteComment(comment);
    });
    const cancel = root.document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", cancelCommentAction);
    actions.replaceChildren(message, confirm, cancel);
    confirm.focus();
  }

  async function renderComments(pendingItems) {
    const list = element("commentList");
    const editors = new Map();
    for (const card of [...list.children]) {
      if (card.dataset.editing === "true") editors.set(card.dataset.commentId, card);
      else list.removeChild(card);
    }
    // Disconnecting an active textarea loses its selection and dismisses the iOS keyboard.
    const cards = [];
    for (const comment of state.comments) {
      const editingCard = editors.get(comment.commentId);
      if (editingCard) {
        for (const card of cards) list.insertBefore(card, editingCard);
        cards.length = 0;
      } else {
        cards.push(commentCard(comment, false));
      }
    }
    for (const card of cards) list.appendChild(card);
    const pending = compactOutbox(pendingItems || []);
    for (const comment of pending) list.appendChild(commentCard(comment, true));
  }

  async function replaceCommentSnapshots(readingId, comments) {
    const existing = await state.store.getAll("commentSnapshot");
    for (const snapshot of existing) {
      if (snapshot.readingId === readingId) await state.store.delete("commentSnapshot", snapshot.commentId);
    }
    for (const comment of comments || []) {
      if (comment && comment.commentId) await state.store.put("commentSnapshot", comment);
    }
  }

  function updateReadingCompletion(readingId, comments, outbox) {
    const completedAuthors = new Set();
    state.calendarParticipants.forEach((participant) => {
      const participantOutbox = participant.authorId === state.session.authorId ? outbox : [];
      if (readingHasActiveComment(comments, participantOutbox, participant.authorId, readingId)) {
        completedAuthors.add(participant.authorId);
      }
    });
    state.completionByReadingId.set(readingId, completedAuthors);
    state.completedReadingIds = deriveCurrentReaderCompletion();
    if (state.store && state.plan && state.session) {
      state.store.put("calendarCompletion", {
        readingId,
        planVersion: state.plan.planVersion,
        completionByAuthorId: Object.fromEntries(
          state.calendarParticipants.map((participant) => [participant.authorId, completedAuthors.has(participant.authorId)])
        ),
        syncedAt: new Date().toISOString()
      }).catch(() => {});
    }
    if (state.view === "home") renderCalendar();
    return completedAuthors.has(state.session.authorId);
  }

  async function loadCachedDiscussion(readingId, context) {
    const [snapshots, outbox] = await Promise.all([
      state.store.getAll("commentSnapshot"),
      state.store.getAll("commentOutbox")
    ]);
    if (!readingViewIsCurrent(context)) return;
    const comments = snapshots.filter((item) => item.readingId === readingId && !item.deletedAt);
    const pending = outbox.filter((item) => item.readingId === readingId);
    if (state.currentEntry && state.currentEntry.readingId === readingId) {
      state.comments = comments;
      await renderComments(pending);
    }
    if (!readingViewIsCurrent(context)) return;
    updateReadingCompletion(readingId, comments, pending);
  }

  async function refreshComments(options) {
    const readingId = options && options.readingId || (state.currentEntry && state.currentEntry.readingId);
    if (!readingId) return;
    const context = captureReadingView(readingId);
    const token = ++state.commentSyncToken;
    const access = await recoverServerAccess();
    if (!readingViewIsCurrent(context)) return;
    if (access === null) return;
    if (!access) {
      await loadCachedDiscussion(readingId, context);
      return;
    }
    try {
      const comments = await state.adapter.listComments(readingId);
      if (!readerSessionIsCurrent(context)) return;
      await replaceCommentSnapshots(readingId, comments);
      const outbox = (await state.store.getAll("commentOutbox"))
        .filter((item) => item.readingId === readingId);
      updateReadingCompletion(readingId, comments, outbox);
      if (readingViewIsCurrent(context) && token === state.commentSyncToken) {
        state.comments = comments;
        await renderComments(outbox);
        if (readingViewIsCurrent(context)) setReaderStatus("discussion", "");
      }
    } catch {
      if (!readerSessionIsCurrent(context)) return;
      const snapshots = (await state.store.getAll("commentSnapshot"))
        .filter((item) => item.readingId === readingId && !item.deletedAt);
      const outbox = (await state.store.getAll("commentOutbox"))
        .filter((item) => item.readingId === readingId);
      updateReadingCompletion(readingId, snapshots, outbox);
      if (readingViewIsCurrent(context) && token === state.commentSyncToken) {
        state.comments = snapshots;
        await renderComments(outbox);
        if (readingViewIsCurrent(context)) setReaderStatus("discussion", "Couldn’t sync discussion. Showing saved comments.", {
          action: () => syncSharedActivity().catch(() => {}), actionLabel: "Retry discussion sync"
        });
      }
    }
  }

  async function queueComment(payload) {
    const item = {
      ...payload,
      queuedAt: new Date().toISOString(),
      status: "pending"
    };
    await state.store.put("commentOutbox", item);
    await updateCacheInspector();
    return item;
  }

  async function submitNewComment(event) {
    event.preventDefault();
    const body = element("commentBody").value.trim();
    if (!body || !state.currentEntry) return;
    const context = captureReadingView(state.currentEntry.readingId);
    if (!readingViewIsCurrent(context) || state.readingUnavailableId === context.readingId) return;
    const clientRequestId = createRequestId("comment-create");
    await queueComment({
      clientRequestId,
      localTempId: createRequestId("local-comment"),
      eventType: "create",
      planVersion: state.plan.planVersion,
      readingId: context.readingId,
      body,
      baseRevision: 0
    });
    if (!readerSessionIsCurrent(context)) return;
    await context.store.delete("commentDrafts", `comment:${context.readingId}`);
    if (readingViewIsCurrent(context)) {
      element("commentBody").value = "";
      await refreshComments({readingId: context.readingId});
    }
    await flushOutbox();
  }

  async function editComment(comment, revised, card) {
    const normalized = String(revised || "").trim();
    const changed = normalized && normalized !== comment.body;
    if (changed) {
      await queueComment({
        clientRequestId: createRequestId("comment-edit"),
        eventType: "edit",
        planVersion: comment.planVersion,
        readingId: comment.readingId,
        commentId: comment.commentId,
        body: normalized,
        baseRevision: comment.revision
      });
    }
    delete card.dataset.editing;
    await refreshComments();
    if (changed) await flushOutbox();
  }

  async function deleteComment(comment) {
    await queueComment({
      clientRequestId: createRequestId("comment-delete"),
      eventType: "delete",
      planVersion: comment.planVersion,
      readingId: comment.readingId,
      commentId: comment.commentId,
      body: "",
      baseRevision: comment.revision
    });
    await refreshComments();
    await flushOutbox();
  }

  async function flushOutbox() {
    const access = await recoverServerAccess();
    if (access === null) return;
    if (!access) {
      const queued = compactOutbox(await state.store.getAll("commentOutbox"));
      setReaderStatus("outbox", queued.length
        ? `${queued.length} comment update${queued.length === 1 ? "" : "s"} saved locally · awaiting secure access`
        : "");
      return;
    }
    const queued = compactOutbox(await state.store.getAll("commentOutbox"));
    if (!queued.length) {
      setReaderStatus("outbox", "");
      await refreshComments();
      return;
    }
    for (const item of queued) {
      try {
        const result = await state.adapter.submitCommentEvent(item);
        await state.store.delete("commentOutbox", item.clientRequestId);
        if (result && result.event) await state.store.put("commentSnapshot", result.event);
      } catch (error) {
        if (explicitAccessFailure(error)) {
          state.serverAccessConfirmed = false;
          handleFatalError(error);
          return;
        }
        await state.store.put("commentOutbox", {...item, status: "error", errorCode: error.code || "SYNC_FAILED"});
        setReaderStatus("outbox", retainedOutboxFailureStatus(error), {
          action: () => syncSharedActivity().catch(() => {}), actionLabel: "Retry pending comments"
        });
        break;
      }
    }
    await refreshComments();
    await updateCacheInspector();
    const remaining = await state.store.getAll("commentOutbox");
    if (!remaining.length) setReaderStatus("outbox", "");
  }

  async function syncSharedActivity() {
    const access = await recoverServerAccess({force: true});
    if (access === null) return;
    if (!access) {
      setReaderStatus("connection", "Couldn’t confirm secure access. Saved readings remain available.", {
        action: () => syncSharedActivity().catch(() => {}), actionLabel: "Retry secure sync"
      });
      return;
    }
    const refresh = await retryOpenReadingSync();
    if (refresh.state === "denied") return;
    await flushOutbox();
  }

  async function updateCacheInspector() {
    if (!state.store || !state.policy) return;
    const [scripture, content, completion, outbox, drafts, snapshots, mockEvents, credential] = await Promise.all([
      state.store.getAll("scriptureCache"),
      state.store.getAll("privateContent"),
      state.store.getAll("calendarCompletion"),
      state.store.getAll("commentOutbox"),
      state.store.getAll("commentDrafts"),
      state.store.getAll("commentSnapshot"),
      state.store.getAll("commentEvents"),
      state.store.get("deviceCredentials", "reader-code")
    ]);
    const freshContent = [];
    let bootstrapCached = false;
    const cacheContext = privateCacheContext();
    for (const record of content) {
      if (record.readingId === BOOTSTRAP_CACHE_KEY) {
        bootstrapCached = bootstrapRecordIsFresh(record, Date.now(), credential);
        if (!bootstrapCached) await state.store.delete("privateContent", record.readingId);
      } else if ((record.cacheContext === cacheContext || (!record.cacheContext && cacheContext === "apps-script")) &&
          privateRecordIsFresh(record, Date.now(), state.plan && state.plan.planVersion)) {
        freshContent.push(record);
      } else {
        await state.store.delete("privateContent", record.readingId);
      }
    }
    const policyState = root.DBRProviderPolicy.inspectCache(scripture, state.policy);
    element("cacheInspector").textContent = JSON.stringify({
      storageMode: state.store.mode,
      clientBuildId: CLIENT_BUILD_ID,
      clientDeliveryMode: CLIENT_DELIVERY_MODE,
      staticReleaseSource: root.DBRStaticRelease && root.DBRStaticRelease.source || null,
      serverBuildId: state.bootstrap && state.bootstrap.appBuildId,
      lastFatal: state.lastFatal,
      providerPolicy: policyState,
      offlineReadingWindowDays: state.config.offlineReadingWindowDays,
      bootstrapCached,
      serverAccessConfirmed: state.serverAccessConfirmed,
      privateContentEntries: freshContent.length,
      priorityReadingTarget: HOT_READING_COUNT,
      scriptureMemoryEntries: state.scriptureMemoryByReadingId.size,
      verseOfDayMemoryEntries: state.verseOfDayMemoryByReadingId.size,
      scripturePersistentEntries: scripture.length,
      scriptureMemoryOnly: false,
      calendarCompletionEntries: completion.length,
      cachedCommentSnapshots: snapshots.length,
      localMockRevisionEvents: mockEvents.length,
      offlineDrafts: drafts.length,
      pendingCommentEvents: outbox.length,
      highlightsPersistedLocally: false,
      readerCodeStored: Boolean(credential && credential.readerCode),
      serviceWorkerRegistered: Boolean(root.document && root.document.documentElement &&
        root.document.documentElement.dataset.pwaServiceWorker === "registered"),
      startupTiming: startupTimingSnapshot()
    }, null, 2);
  }

  async function clearDownloadedData() {
    const button = element("clearDownloadedData");
    if (button.dataset.confirmClear !== "true") {
      button.dataset.confirmClear = "true";
      button.textContent = "Confirm clear downloaded data";
      button.setAttribute("aria-label", "Confirm clearing all downloaded data from this browser");
      setReaderStatus("device", "Press the clear button again to remove local data");
      root.setTimeout(() => {
        if (button.dataset.confirmClear === "true") {
          delete button.dataset.confirmClear;
          button.textContent = "Clear downloaded data";
          button.removeAttribute("aria-label");
        }
      }, 10000);
      return;
    }
    delete button.dataset.confirmClear;
    button.textContent = "Clear downloaded data";
    button.removeAttribute("aria-label");
    const credential = await state.store.get("deviceCredentials", "reader-code");
    privatePayloadRequests.clear();
    commentaryRefresh.clear();
    await state.store.clearAll();
    if (credential && credential.readerCode) await state.store.put("deviceCredentials", credential);
    element("commentBody").value = "";
    state.comments = [];
    state.privatePayloadByReadingId = new Map();
    state.verifiedPreparation = null;
    state.privatePayloadRequestByReadingId = new Map();
    state.readingRevalidationById = new Map();
    resetScriptureMemory();
    state.completionByReadingId = new Map();
    state.completedReadingIds = new Set();
    element("commentList").replaceChildren();
    notifyHighlightEnhancer();
    await updateCacheInspector();
    renderCalendar();
    delete element("offlinePackStatus").dataset.state;
    element("offlinePackStatus").textContent = "Downloaded reading data cleared. Reader access remains remembered; reconnect to prepare the offline window again.";
    setReaderStatus("device", "");
    if (state.currentEntry && state.currentEntry.kind === "chapter") await loadScripture(state.currentEntry);
    if (state.view === "home") resumeOnlineWork();
  }

  async function forgetReaderAccess() {
    const button = element("forgetReaderAccess");
    if (button.dataset.confirmForget !== "true") {
      button.dataset.confirmForget = "true";
      button.textContent = "Confirm forget reader code";
      button.setAttribute("aria-label", "Confirm forgetting reader access for this browser");
      setReaderStatus("device", "Press the forget button again to require the reader code next time");
      root.setTimeout(() => {
        if (button.dataset.confirmForget === "true") {
          delete button.dataset.confirmForget;
          button.textContent = "Forget reader code";
          button.removeAttribute("aria-label");
        }
      }, 10000);
      return;
    }
    button.disabled = true;
    try {
      await state.adapter.forgetReaderEnrollment();
      await clearPrivateDataAfterAccessFailure();
      showReaderCodeGate(appError("Reader access was forgotten. Enter your code to enroll this account again.", "READER_CODE_REQUIRED"));
    } catch {
      setReaderStatus("device", "Reader access could not be forgotten. Reconnect and retry.");
    } finally {
      delete button.dataset.confirmForget;
      button.textContent = "Forget reader code";
      button.removeAttribute("aria-label");
      button.disabled = false;
    }
  }

  function resumeOnlineWork() {
    if (state.adapter && state.adapter.kind === "apps-script" && !state.serverAccessConfirmed && state.plan && state.session) {
      if (state.view === "reading") retryOpenReadingSync().catch(() => {});
      else recoverServerAccess().then((access) => {
        if (access === true) resumeOnlineWork();
      }).catch(() => {});
      return;
    }
    if (!serverCallsAllowed()) return;
    warmPriorityWindow().catch(() => {});
    flushOutbox().catch(() => setReaderStatus("outbox", "Pending comment sync failed"));
    notifyHighlightEnhancer();
    if (state.view === "home") syncCalendarCompletion().catch(() => {});
    else retryOpenReadingSync().catch(() => {});
  }

  function resumeApplication() {
    const dateChanged = refreshCurrentCalendarDate();
    if (state.view === "home") renderCalendar();
    resumeOnlineWork();
  }

  function focusCommentComposer() {
    const composer = element("commentBody");
    if (composer && !composer.disabled && root.document.activeElement !== composer) composer.focus();
  }

  function wireEvents() {
    if (state.uiWired) return;
    state.uiWired = true;
    element("brandHomeButton").addEventListener("click", () => showHome());
    element("calendarHomeButton").addEventListener("click", () => showHome());
    element("refreshCalendar").addEventListener("click", () => syncCalendarCompletion().catch(() => {}));
    element("previousMonth").addEventListener("click", () => {
      state.calendarMonthDate = shiftMonth(state.calendarMonthDate, -1);
      state.selectedCalendarDate = null;
      renderCalendar();
      syncCalendarCompletion().catch(() => {});
    });
    element("nextMonth").addEventListener("click", () => {
      state.calendarMonthDate = shiftMonth(state.calendarMonthDate, 1);
      state.selectedCalendarDate = null;
      renderCalendar();
      syncCalendarCompletion().catch(() => {});
    });
    element("openSelectedReading").addEventListener("click", () => {
      const readingId = element("openSelectedReading").dataset.readingId;
      if (readingId) openReading(readingId).catch(error => handleFatalError(error, "reading-open"));
    });
    element("libraryBookSelect").addEventListener("change", (event) => {
      renderLibraryPicker({bookId: event.target.value});
    });
    element("libraryResourceSelect").addEventListener("change", (event) => {
      const resource = catalogResourceByKey(state.libraryCatalog, event.target.value);
      renderLibraryPicker({bookId: resource && resource.bookId, resourceKey: event.target.value});
    });
    element("libraryOpenButton").addEventListener("click", () => {
      openSelectedLibraryResource().catch(error => handleFatalError(error, "library-open"));
    });
    [0, 1, 2].forEach((index) => {
      element(`pageStep${index}`).addEventListener("click", () => setReadingPage(index));
    });
    element("previousPage").addEventListener("click", () => setReadingPage(state.currentPage - 1));
    element("nextPage").addEventListener("click", () => setReadingPage(state.currentPage + 1));
    element("finishReading").addEventListener("click", () => showHome());
    element("retryScripture").addEventListener("click", () => state.currentEntry && loadScripture(state.currentEntry, {
      passageIndex: state.activeScripturePassageIndex
    }));
    element("refreshComments").addEventListener("click", () => syncSharedActivity().catch(() => setReaderStatus("discussion", "Discussion sync failed")));
    element("commentForm").addEventListener("submit", submitNewComment);
    const commentBody = element("commentBody");
    commentBody.addEventListener("input", scheduleDraftSave);
    commentBody.addEventListener("pointerup", focusCommentComposer);
    commentBody.addEventListener("click", focusCommentComposer);
    element("syncOutbox").addEventListener("click", () => syncSharedActivity().catch(() => setReaderStatus("outbox", "Pending comment sync failed")));
    element("clearDownloadedData").addEventListener("click", clearDownloadedData);
    element("forgetReaderAccess").addEventListener("click", forgetReaderAccess);
    root.addEventListener("online", () => {
      setReaderStatus("offline", "");
      resumeApplication();
    });
    root.addEventListener("pageshow", resumeApplication);
    root.document.addEventListener("visibilitychange", () => {
      if (root.document.visibilityState === "visible") resumeApplication();
      else commentaryRefresh.pause();
    });
    root.addEventListener("offline", () => setReaderStatus("offline", "Offline · drafts stay on this device"));
    if (root.navigator && root.navigator.onLine === false) setReaderStatus("offline", "Offline · drafts stay on this device");
  }

  function showReaderCodeGate(error) {
    privatePayloadRequests.clear();
    commentaryRefresh.clear();
    if (root.DBRBoot && typeof root.DBRBoot.ready === "function") root.DBRBoot.ready();
    element("appMain").hidden = true;
    element("readerCodeGate").hidden = false;
    element("authStatus").textContent = "Reader code required";
    element("readerCodeStatus").textContent = error && error.message
      ? error.message
      : "Enter the private reader code assigned to you.";
    element("readerCodeInput").value = "";
    state.readerCodeSubmitting = false;
    updateReaderCodeSubmitState();
    element("readerCodeInput").focus();
    if (readerStatus) {
      for (const [key, entry] of readerStatus.entries) {
        if (entry.copy) setReaderStatus(key, "");
      }
    }
  }

  function hideReaderCodeGate() {
    element("readerCodeGate").hidden = true;
    element("appMain").hidden = false;
  }

  function applyBootstrapState(bootstrap) {
    state.bootstrap = bootstrap;
    state.config = bootstrap.config;
    state.plan = validatePlan(bootstrap.plan);
    state.preparedReadingIds = preparedReadingIdSet(bootstrap, state.plan);
    state.policy = root.DBRProviderPolicy.validatePolicy(bootstrap.providerPolicy);
    state.session = bootstrap.session;
    state.sources = bootstrap.sources || [];
    if (!state.session || !state.session.authorId || !state.session.displayName) {
      throw appError("The server did not provide an authorized display identity.", "AUTH_REQUIRED");
    }
    const participants = Array.isArray(bootstrap.participants) ? bootstrap.participants.map((participant) => ({
      authorId: String(participant && participant.authorId || ""),
      displayName: String(participant && participant.displayName || "")
    })) : [];
    if (participants.length !== 2 || new Set(participants.map((participant) => participant.authorId)).size !== 2 ||
        participants.some((participant) => !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(participant.authorId) ||
          !participant.displayName || participant.displayName.length > 80) ||
        !participants.some((participant) => participant.authorId === state.session.authorId)) {
      throw appError("The server did not provide the expected two-reader roster.", "AUTH_REQUIRED");
    }
    state.calendarParticipants = participants;
  }

  async function installBootstrap(bootstrap, options) {
    const hadApplication = Boolean(state.plan && state.session);
    const previousPlanVersion = state.plan && state.plan.planVersion;
    const previousCalendarRevision = state.plan && state.plan.calendarRevision;
    const previousAppBuildId = state.bootstrap && state.bootstrap.appBuildId;
    applyBootstrapState(bootstrap);
    if (hadApplication && (previousPlanVersion !== state.plan.planVersion || previousCalendarRevision !== state.plan.calendarRevision ||
        previousAppBuildId !== bootstrap.appBuildId)) resetScriptureMemory();
    hideReaderCodeGate();
    element("authStatus").textContent = state.adapter.kind === "mock"
      ? "Local mock · fabricated data"
      : options && options.cached
        ? `Saved copy for ${state.session.displayName} · checking access`
        : `Reading as ${state.session.displayName}`;
    const esvNotice = state.policy.requiredAttribution.notice || FALLBACK_ESV_NOTICE;
    element("esvNotice").textContent = esvNotice;
    element("verseOfDayNotice").textContent = esvNotice;
    element("selectedDayVerseNotice").textContent = esvNotice;
    wireEvents();
    renderLibraryPicker();
    const now = new Date();
    state.schedule = calculateSchedule(state.plan, state.config, now);
    state.activeCalendarDate = calendarDateInTimeZone(now, state.config.timezone);
    await hydrateCalendarCompletion();
    markStartupMilestone(options && options.cached ? "cachedCalendarVisible" : "calendarVisible");
    if (!hadApplication || previousPlanVersion !== state.plan.planVersion || state.view === "home") {
      showHome({focus: false, sync: false});
    }
    if (!options || !options.cached) configureBuildUpdate(bootstrap);
    if (root.DBRBoot && typeof root.DBRBoot.ready === "function") root.DBRBoot.ready();
  }

  async function rememberConfirmedDevice() {
    if (state.adapter.kind !== "apps-script" || !state.session) return;
    const prior = await state.store.get("deviceCredentials", "reader-code");
    const record = {
      credentialId: "reader-code",
      readerCode: state.readerCode || prior && prior.readerCode || "",
      verifiedAt: new Date().toISOString(),
      authorId: state.session.authorId,
      persistentStorage: Boolean(prior && prior.persistentStorage)
    };
    await state.store.put("deviceCredentials", record);
    requestPersistentStorage().then(async (persistentStorage) => {
      await state.store.put("deviceCredentials", {...record, persistentStorage});
    }).catch(() => {});
  }

  async function clearPrivateDataAfterAccessFailure() {
    state.readerSessionEpoch += 1;
    state.readingLoadToken += 1;
    root.clearTimeout(draftSaveTimer);
    privatePayloadRequests.clear();
    commentaryRefresh.clear();
    await state.store.clearAll();
    state.readerCode = "";
    state.bootstrap = null;
    state.activeCalendarDate = null;
    state.config = null;
    state.plan = null;
    state.preparedReadingIds = new Set();
    clearLibraryPicker();
    state.policy = null;
    state.session = null;
    state.sources = [];
    state.comments = [];
    state.privatePayloadByReadingId = new Map();
    state.verifiedPreparation = null;
    state.privatePayloadRequestByReadingId = new Map();
    state.readingRevalidationById = new Map();
    resetScriptureMemory();
    state.currentScripture = null;
    state.currentVerseCommentary = null;
    state.currentHenrySourceLink = null;
    notifyHighlightEnhancer();
    state.calendarParticipants = [];
    state.completionByReadingId = new Map();
    state.completedReadingIds = new Set();
  }

  function startConfirmedBackgroundWork() {
    warmPriorityWindow().catch(() => {});
    syncCalendarCompletion().catch(() => {});
    flushOutbox().catch(() => {});
    notifyHighlightEnhancer();
    if (state.view === "reading" && state.currentEntry) {
      refreshComments({background: true, readingId: state.currentEntry.readingId}).catch(() => {});
      if (state.currentEntry.kind === "chapter") {
        loadScripture(state.currentEntry, {passageIndex: state.activeScripturePassageIndex}).catch(() => {});
      }
    }
    scheduleOfflinePrefetch();
  }

  async function refreshBootstrapAfterConfirmation(expectedAuthorId) {
    try {
      const bootstrap = await state.adapter.getBootstrapData();
      if (!bootstrap.session || bootstrap.session.authorId !== expectedAuthorId) {
        throw appError("The authorized reader changed while refreshing private data.", "AUTH_REQUIRED");
      }
      await installBootstrap(bootstrap, {cached: false});
      await persistBootstrap(bootstrap);
      return true;
    } catch (error) {
      if (explicitAccessFailure(error)) {
        state.serverAccessConfirmed = false;
        await clearPrivateDataAfterAccessFailure();
        handleFatalError(error);
        return null;
      }
      setReaderStatus("connection", "Couldn’t refresh the study service. Saved data is still available.", {
        action: () => syncSharedActivity().catch(() => {}), actionLabel: "Retry secure sync"
      });
      return false;
    }
  }

  async function confirmServerAccess(options) {
    if (state.authorizationPromise) return state.authorizationPromise;
    const expectedAuthorId = options && options.expectedAuthorId;
    const hadCachedShell = Boolean(options && options.hadCachedShell);
    const run = async () => {
      try {
        if (hadCachedShell) {
          const confirmation = await state.adapter.confirmReaderAccess();
          if (!confirmation.session || confirmation.session.authorId !== expectedAuthorId) {
            throw appError("The authorized reader does not match this device's saved reader.", "AUTH_REQUIRED");
          }
          const confirmedParticipants = Array.isArray(confirmation.participants)
            ? confirmation.participants.map((participant) => participant && participant.authorId)
            : [];
          const cachedParticipants = state.calendarParticipants.map((participant) => participant.authorId);
          if (JSON.stringify(confirmedParticipants) !== JSON.stringify(cachedParticipants)) {
            throw appError("The authorized reader roster changed.", "AUTH_REQUIRED");
          }
          const refreshed = await refreshBootstrapAfterConfirmation(expectedAuthorId);
          if (!refreshed) return false;
          state.serverAccessConfirmed = true;
          markStartupMilestone("authorizationConfirmed");
          state.bootstrap = {...state.bootstrap, appBuildId: confirmation.appBuildId, appUrl: confirmation.appUrl};
          configureBuildUpdate(confirmation);
          element("authStatus").textContent = `Reading as ${state.session.displayName}`;
          await rememberConfirmedDevice();
          setBanner("");
          setReaderStatus("connection", "");
          startConfirmedBackgroundWork();
          return true;
        }
        const bootstrap = await state.adapter.getBootstrapData();
        if (expectedAuthorId && (!bootstrap.session || bootstrap.session.authorId !== expectedAuthorId)) {
          throw appError("The authorized reader does not match this device's saved reader.", "AUTH_REQUIRED");
        }
        state.serverAccessConfirmed = true;
        markStartupMilestone("authorizationConfirmed");
        await installBootstrap(bootstrap, {cached: false});
        await rememberConfirmedDevice();
        await persistBootstrap(bootstrap);
        setBanner("");
        setReaderStatus("connection", "");
        startConfirmedBackgroundWork();
        return true;
      } catch (error) {
        state.serverAccessConfirmed = false;
        if (explicitAccessFailure(error)) {
          await clearPrivateDataAfterAccessFailure();
          throw error;
        }
        if (!hadCachedShell) throw error;
        element("authStatus").textContent = state.session
          ? `Offline copy for ${state.session.displayName}`
          : "Offline saved copy";
        setReaderStatus("connection", "The secure connection is unavailable. Saved readings remain accessible and new comments stay on this device.", {
          title: "Secure connection unavailable", action: () => syncSharedActivity().catch(() => {}), actionLabel: "Retry secure sync"
        });
        return false;
      }
    };
    const promise = run();
    state.authorizationPromise = promise;
    try {
      return await promise;
    } finally {
      if (state.authorizationPromise === promise) state.authorizationPromise = null;
    }
  }

  async function startAuthorizedApplication(options) {
    if (state.adapter.kind === "mock") {
      state.serverAccessConfirmed = true;
      markStartupMilestone("authorizationConfirmed");
      const bootstrap = await state.adapter.getBootstrapData();
      await installBootstrap(bootstrap, {cached: false});
      startConfirmedBackgroundWork();
      return;
    }
    const credential = options && options.credential;
    if (options && options.allowCached && credential) {
      const cached = await cachedBootstrapForCredential(credential);
      if (cached) {
        state.serverAccessConfirmed = false;
        await installBootstrap(cached, {cached: true});
        confirmServerAccess({expectedAuthorId: credential.authorId, hadCachedShell: true})
          .catch(handleFatalError);
        return;
      }
    }
    await confirmServerAccess({
      expectedAuthorId: options && options.expectedAuthorId,
      hadCachedShell: false
    });
  }

  function updateReaderCodeSubmitState() {
    const input = element("readerCodeInput");
    const submit = element("readerCodeSubmit");
    if (!input || !submit) return;
    submit.disabled = state.readerCodeSubmitting || !readerCodeLooksReady(input.value);
  }

  function wireReaderCodeForm() {
    const input = element("readerCodeInput");
    ["input", "change", "keyup"].forEach((eventName) => input.addEventListener(eventName, updateReaderCodeSubmitState));
    input.addEventListener("paste", () => root.setTimeout(updateReaderCodeSubmitState, 0));
    updateReaderCodeSubmitState();
    element("readerCodeForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = element("readerCodeSubmit");
      const code = input.value.trim();
      if (!readerCodeLooksReady(code)) {
        element("readerCodeStatus").textContent = "Paste the complete reader code before unlocking.";
        updateReaderCodeSubmitState();
        return;
      }
      state.readerCodeSubmitting = true;
      updateReaderCodeSubmitState();
      state.readerCode = code;
      try {
        await startAuthorizedApplication({allowCached: false});
      } catch (error) {
        state.readerCode = "";
        await state.store.delete("deviceCredentials", "reader-code");
        if (["READER_CODE_REQUIRED", "READER_CODE_INVALID", "AUTH_REQUIRED", "ACCESS_DENIED", "WRONG_EXECUTION_IDENTITY"].includes(error.code)) {
          showReaderCodeGate(error);
        } else {
          handleFatalError(error);
        }
      } finally {
        state.readerCodeSubmitting = false;
        updateReaderCodeSubmitState();
      }
    });
  }

  async function init() {
    state.lastFatal = readFatalDiagnostic();
    installReaderStatus();
    state.store = await createBrowserStore();
    state.adapter = root.google && root.google.script && root.google.script.run
      ? productionAdapter()
      : localAdapter(state.store);
    wireReaderCodeForm();
    if (state.adapter.kind === "apps-script") {
      const credential = await state.store.get("deviceCredentials", "reader-code");
      state.readerCode = credential && credential.readerCode ? credential.readerCode : "";
      try {
        await startAuthorizedApplication({allowCached: true, credential});
      } catch (error) {
        if (["READER_CODE_REQUIRED", "READER_CODE_INVALID"].includes(error.code)) {
          state.readerCode = "";
          await state.store.delete("deviceCredentials", "reader-code");
          showReaderCodeGate(error);
          return;
        }
        throw error;
      }
      return;
    }
    await startAuthorizedApplication({allowCached: false});
  }

  function handleFatalError(error, phase) {
    if (root.DBRBoot && typeof root.DBRBoot.ready === "function") root.DBRBoot.ready();
    const code = recordFatalDiagnostic(error, phase).code;
    if (explicitAccessFailure(error) && state.adapter && state.adapter.kind === "apps-script") {
      state.serverAccessConfirmed = false;
      const message = ["READER_CODE_REQUIRED", "READER_CODE_INVALID"].includes(code)
        ? error.message
        : "Access could not be confirmed. Check your private reader code and connection.";
      showReaderCodeGate(appError(message, code));
      return;
    }
    const publicMessage = ["AUTH_REQUIRED", "ACCESS_DENIED", "WRONG_EXECUTION_IDENTITY"].includes(code)
      ? "Access could not be confirmed. Check your private reader code and connection."
      : "The reader could not finish opening. Reopen the app and retry this reading.";
    setBanner(`${publicMessage} Error code: ${code}.`, "error");
    ["nextPage", "finishReading", "submitComment", "refreshComments", "refreshCalendar", "syncOutbox", "openSelectedReading", "previousMonth", "nextMonth"].forEach((id) => {
      if (element(id)) element(id).disabled = true;
    });
  }

  return {
    bootstrapRecordIsFresh,
    bookNameForId,
    buildPreparedLibraryCatalog,
    buildMonthCalendar,
    calendarDateInTimeZone,
    calculateSchedule,
    calculateLibrarySchedule,
    catalogResourceByKey,
    civilDayNumber,
    compactOutbox,
    contentServiceFailure,
    recoverableContentFailure,
    safeFatalErrorCode,
    privateRecordIsUsable,
    privatePayloadIsPrepared,
    privatePayloadHasRenderableShape,
    commentStoreFailure,
    createRequestId,
    createBrowserStore,
    createCommentaryRefreshController,
    createPrivatePayloadRequestTracker,
    commentaryRefreshPresentation,
    dateOnlyForDay,
    datePartsInTimeZone,
    evaluateContentReadiness,
    evaluatePreparationReadiness,
    preparationNotice,
    esvReferenceForPassage,
    esvUrlForPassages,
    extractNumberedVerseText,
    formatReadingDate,
    handleFatalError,
    init,
    parseDateOnly,
    preparedReadingIdSet,
    publicationReadiness,
    priorityReadingEntries,
    privatePayloadNeedsBlockingRefresh,
    privatePayloadRevision,
    privateRecordIsFresh,
    retainedCalendarFailureStatus,
    retainedOutboxFailureStatus,
    readingContentIsPrepared,
    hasCompleteHenryVerseLayer,
    readingRequiresPartitionedScripture,
    readingPreparationReport,
    readingHasActiveComment,
    readerCodeLooksReady,
    normalizedDraftBody,
    normalizedBookCommentaryResource,
    normalizedVerseCommentaryShard,
    normalizedVerseOfTheDay,
    ensureCurrentHighlightAccess,
    listCurrentHighlights,
    libraryPositionLabel,
    occurrencePositionLabel,
    registerHighlightEnhancer,
    renderSafeMarkdown,
    safeExternalUrl,
    safeVersionedAppUrl,
    setReaderStatus,
    selectedDayVerseSelection,
    scriptureFailureMayRetry,
    scriptureDisplaySegments,
    scriptureRequestSelection,
    scriptureResponseMatchesRequest,
    scripturePassageIndexForSelection,
    scripturePrefetchPassageIndex,
    scriptureRetentionTargetCount,
    requestScriptureWithRetry,
    splitNumberedVerses,
    splitComprehensiveSections,
    partitionComprehensiveSynthesis,
    submitCurrentHighlightEvent,
    startupTimingSnapshot,
    titleForEntry,
    verseReferenceLabel,
    verseBelongsToPassage,
    verseTextFromScripture,
    validatePlan
  };
});
