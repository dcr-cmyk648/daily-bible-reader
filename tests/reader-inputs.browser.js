const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const path = require("node:path");
const {test} = require("node:test");
const {devices, webkit} = require("playwright-core");
const {preparationFixture} = require("./helpers/preparation-fixture.js");

const root = path.join(__dirname, "..");
const origin = "http://reader.test";
const reader = origin + "/app/frontend/";
const mime = {".html": "text/html", ".css": "text/css", ".js": "application/javascript", ".json": "application/json"};
const draft = "Fabricated local discussion draft";

async function readerPage(browser) {
  const {defaultBrowserType, ...iphone} = devices["iPhone 13"];
  const context = await browser.newContext({...iphone, viewport: {width: 390, height: 844}, reducedMotion: "reduce"});
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-08-11T16:00:00Z"));
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const filename = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const type = mime[path.extname(filename)];
    if (!type) return route.abort();
    let body = await readFile(path.join(root, filename), "utf8");
    if (filename === "/app/frontend/app.js") {
      // Hold just the async operations that can overlap a real tap and typing.
      body = body.replace("    bootstrapRecordIsFresh,", "    inputTest: {state, refreshComments},\n    bootstrapRecordIsFresh,");
    }
    await route.fulfill({contentType: type, body});
  });
  return page;
}

async function assertTyping(page, field, text, expected) {
  await page.keyboard.insertText(text);
  assert.equal(await field.inputValue(), expected);
  assert.ok(await field.evaluate(node => node === document.activeElement), "Text field keeps focus");
}

test("reader code accepts a touch tap and takes typing through a status refresh", async () => {
  const browser = await webkit.launch();
  try {
    const page = await readerPage(browser);
    await page.addInitScript(() => {
      // No reader code is present, so startup renders the sign-in gate locally.
      window.google = {script: {run: {
        withSuccessHandler(success) {
          return {
            withFailureHandler() {
              return {getBootstrapData: () => success({ok: false, error: {code: "READER_CODE_REQUIRED"}})};
            }
          };
        }
      }}};
    });
    await page.goto(reader);
    const field = page.locator("#readerCodeInput");
    await page.locator(".header-brand .eyebrow").tap();
    await field.tap();
    await assertTyping(page, field, "Fabricated-code", "Fabricated-code");
    await page.evaluate(() => DailyBibleReader.setReaderStatus("test", "Fabricated status"));
    await assertTyping(page, field, "-suffix", "Fabricated-code-suffix");
  } finally {
    await browser.close();
  }
});

async function discussionPage(browser) {
  const page = await readerPage(browser);
  await page.goto(reader);
  await page.waitForFunction(() => !document.querySelector("#openSelectedReading").disabled &&
    Boolean(document.querySelector("#openSelectedReading").dataset.readingId));
  const entry = await page.evaluate(() => {
    const {state} = DailyBibleReader.inputTest;
    const id = document.querySelector("#openSelectedReading").dataset.readingId;
    return state.plan.entries.find(item => item.readingId === id);
  });
  const payload = preparationFixture().fallback(entry);
  const first = entry.passages[0];
  payload.commentary.verseOfTheDay = {bookId: first.bookId, chapter: first.chapter, verse: 1};
  await page.evaluate(({entry, payload}) => {
    const {state} = DailyBibleReader.inputTest;
    const get = state.store.get.bind(state.store);
    state.store.get = (store, key) => store === "commentDrafts" && key === "comment:" + entry.readingId && !window.restoreDraft
      ? new Promise(resolve => { window.restoreDraft = () => resolve({body: "Older fabricated draft"}); })
      : get(store, key);
    const getPayload = state.adapter.getReadingPayload.bind(state.adapter);
    state.adapter.getReadingPayload = id => id === entry.readingId ? Promise.resolve(payload) : getPayload(id);
    state.adapter.listComments = async () => [{
      commentId: "fabricated-comment", readingId: entry.readingId, planVersion: state.plan.planVersion,
      authorId: state.session.authorId, displayName: state.session.displayName, body: "Fabricated prior comment", revision: 1,
      updatedAt: "2026-08-11T16:00:00Z"
    }];
  }, {entry, payload});
  await page.locator("#openSelectedReading").tap();
  await page.waitForFunction(() => typeof window.restoreDraft === "function");
  return page;
}

test("Discussion composer preserves a fresh draft and focus through restoration, status updates, and tap-out", async () => {
  const browser = await webkit.launch();
  try {
    const page = await discussionPage(browser);
    const field = page.locator("#commentBody");
    await field.tap();
    await assertTyping(page, field, draft, draft);
    await page.evaluate(() => window.restoreDraft());
    await page.waitForFunction(() => !document.querySelector("#submitComment").disabled);
    await assertTyping(page, field, " continued", draft + " continued");
    const beforeStatus = await page.evaluate(() => [scrollY, document.querySelector(".app-header").offsetHeight]);
    await page.evaluate(() => DailyBibleReader.setReaderStatus("test", "Fabricated status refresh"));
    assert.deepEqual(await page.evaluate(() => [scrollY, document.querySelector(".app-header").offsetHeight]), beforeStatus);
    await assertTyping(page, field, ".", draft + " continued.");
    await page.locator("#readerStatusButton").tap();
    const popover = page.locator("#readerStatusPopover");
    assert.equal(await popover.isVisible(), true);
    await field.tap();
    assert.equal(await popover.isVisible(), false);
    await field.evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
    await assertTyping(page, field, " Again.", draft + " continued. Again.");
    for (const step of ["#pageStep1", "#pageStep2"]) {
      await page.locator(step).tap();
      await field.tap();
      await field.evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
      await assertTyping(page, field, " More.", (await field.inputValue()) + " More.");
    }
  } finally {
    await browser.close();
  }
});

test("Discussion sync keeps the inline comment editor, its focus, and its unsaved value until save or cancel", async () => {
  const browser = await webkit.launch();
  try {
    const page = await discussionPage(browser);
    await page.evaluate(() => window.restoreDraft());
    await page.waitForFunction(() => !document.querySelector("#submitComment").disabled);
    assert.equal(await page.locator("#commentBody").inputValue(), "Older fabricated draft");
    await page.getByRole("button", {name: "Edit comment by Dustin"}).tap();
    const field = page.locator(".comment-editor");
    await field.tap();
    await page.keyboard.press("End");
    await assertTyping(page, field, " continued", "Fabricated prior comment continued");
    await page.evaluate(async () => {
      const {state, refreshComments} = DailyBibleReader.inputTest;
      const list = state.adapter.listComments;
      state.adapter.listComments = async id => {
        const comments = await list(id);
        return [...comments, {...comments[0], commentId: "fabricated-other", body: "Fabricated newly synchronized comment",
          authorId: "fabricated-other-reader"}];
      };
      await refreshComments();
    });
    await page.getByText("Fabricated newly synchronized comment").waitFor();
    await assertTyping(page, field, ".", "Fabricated prior comment continued.");
    await page.getByRole("button", {name: "Cancel", exact: true}).tap();
    const edit = page.getByRole("button", {name: "Edit comment by Dustin"});
    await edit.waitFor();
    assert.equal(await field.count(), 0);
    await page.evaluate(() => {
      const {state} = DailyBibleReader.inputTest;
      const list = state.adapter.listComments;
      state.adapter.submitCommentEvent = async event => {
        state.adapter.listComments = async id => (await list(id)).map(comment => comment.commentId === event.commentId
          ? {...comment, body: event.body, revision: comment.revision + 1}
          : comment);
        window.savedEdit = event;
        return {};
      };
    });
    await edit.tap();
    await field.tap();
    await field.evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
    const revised = "Fabricated prior comment saved";
    await assertTyping(page, field, " saved", revised);
    await page.getByRole("button", {name: "Save edit", exact: true}).tap();
    await page.getByText(revised, {exact: true}).waitFor();
    assert.equal(await field.count(), 0);
    await page.waitForFunction(() => Boolean(window.savedEdit));
    const saved = await page.evaluate(() => window.savedEdit);
    assert.equal(saved.body, revised);
    assert.equal(saved.baseRevision, 1);
  } finally {
    await browser.close();
  }
});
