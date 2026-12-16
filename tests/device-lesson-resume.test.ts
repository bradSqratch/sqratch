import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEVICE_RESUME_TTL_MS, openDeviceLessonResume } from "../src/lib/device-lesson-resume";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(key: string) { return this.map.get(key) ?? null; }
  key(index: number) { return [...this.map.keys()][index] ?? null; }
  removeItem(key: string) { this.map.delete(key); }
  setItem(key: string, value: string) { this.map.set(key, value); }
  keys() { return [...this.map.keys()]; }
}

const scope = { namespace: "viewer-a-lesson-1", media: "media-v1" };
const KEY = `sqratch:lesson-resume:${scope.namespace}`;

test("a missing entry is null, an explicit zero is 0, and a rewind is remembered", () => {
  const storage = new MemoryStorage();
  assert.equal(openDeviceLessonResume(scope, storage)!.position, null, "never stored is not zero");

  const first = openDeviceLessonResume(scope, storage)!;
  first.begin();
  first.write(600);
  first.write(240, true); // the viewer rewound to 4:00 and paused
  assert.equal(openDeviceLessonResume(scope, storage)!.position, 240, "resumes where they stopped, not at the maximum");

  first.write(0, true); // Start over
  assert.equal(openDeviceLessonResume(scope, storage)!.position, 0, "an explicit zero is a real value");
});

test("another viewer or lesson never sees this entry; the key holds no raw identity", () => {
  const storage = new MemoryStorage();
  const mine = openDeviceLessonResume(scope, storage)!;
  mine.begin();
  mine.write(120, true);
  assert.equal(openDeviceLessonResume({ ...scope, namespace: "viewer-b-lesson-1" }, storage)!.position, null);
  assert.equal(openDeviceLessonResume({ ...scope, namespace: "viewer-a-lesson-2" }, storage)!.position, null);
  assert.ok(storage.keys().every((key) => key.startsWith("sqratch:lesson-resume:")));
  assert.ok(!JSON.stringify(storage.keys()).match(/token|session|tag|http/i));
});

test("replacing the lesson media resets to zero instead of reusing the old position", () => {
  const storage = new MemoryStorage();
  const old = openDeviceLessonResume(scope, storage)!;
  old.begin();
  old.write(300, true);
  const replaced = openDeviceLessonResume({ ...scope, media: "media-v2" }, storage)!;
  assert.equal(replaced.position, 0);
  replaced.write(50, true);
  assert.equal(openDeviceLessonResume({ ...scope, media: "media-v2" }, storage)!.position, 50);
});

test("entries expire after 30 days, corrupt entries are ignored and obsolete ones are cleaned up", () => {
  const storage = new MemoryStorage();
  let now = 1_000_000_000_000;
  const clock = () => now;
  const session = openDeviceLessonResume(scope, storage, clock)!;
  session.begin();
  session.write(90, true);
  now += DEVICE_RESUME_TTL_MS - 1;
  assert.equal(openDeviceLessonResume(scope, storage, clock)!.position, 90);

  now += 2;
  storage.setItem("sqratch:lesson-resume:stale", JSON.stringify({ media: "m", seconds: 5, at: 1 }));
  storage.setItem("sqratch:lesson-resume:junk", "not json");
  storage.setItem("sqratch:lesson-resume:negative", JSON.stringify({ media: "m", seconds: -4, at: now }));
  storage.setItem("unrelated", "keep");
  assert.equal(openDeviceLessonResume(scope, storage, clock)!.position, null, "expired");
  assert.deepEqual(storage.keys().sort(), ["unrelated"], "expired, junk and invalid entries are removed; others untouched");
});

test("an older playing tab cannot overwrite a newer choice made in another tab", () => {
  const storage = new MemoryStorage();
  const tabA = openDeviceLessonResume(scope, storage)!;
  tabA.begin();
  tabA.write(500);
  const tabB = openDeviceLessonResume(scope, storage)!;
  tabB.write(100, true); // deliberate rewind in the newer tab
  tabA.write(510); // stale periodic tick from the older tab
  assert.equal(openDeviceLessonResume(scope, storage)!.position, 100);
  tabA.begin(); // pressing Play in tab A is a deliberate takeover
  tabA.write(520);
  assert.equal(openDeviceLessonResume(scope, storage)!.position, 520);
});

test("invalid positions are refused and blocked storage falls back to server progress", () => {
  const storage = new MemoryStorage();
  const handle = openDeviceLessonResume(scope, storage)!;
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) handle.write(bad, true);
  assert.equal(storage.getItem(KEY), null);

  const blocked = {
    get length(): number { throw new DOMException("denied", "SecurityError"); },
    key() { throw new DOMException("denied", "SecurityError"); },
    getItem() { throw new DOMException("denied", "SecurityError"); },
    setItem() { throw new DOMException("denied", "SecurityError"); },
    removeItem() { throw new DOMException("denied", "SecurityError"); },
    clear() {},
  } as unknown as Storage;
  assert.equal(openDeviceLessonResume(scope, blocked), null, "callers treat null as 'use the server position'");

  const full = new MemoryStorage();
  const opened = openDeviceLessonResume(scope, full)!;
  full.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); };
  assert.doesNotThrow(() => { opened.begin(); opened.write(10, true); });
});

test("the store keeps at most 100 entries, newest first", () => {
  const storage = new MemoryStorage();
  let now = 2_000_000_000_000;
  for (let n = 0; n < 130; n += 1) {
    now += 1000;
    const entry = openDeviceLessonResume({ namespace: `ns-${n}`, media: "m" }, storage, () => now)!;
    entry.begin();
    entry.write(n + 1, true);
  }
  now += 1000;
  openDeviceLessonResume({ namespace: "ns-final", media: "m" }, storage, () => now);
  assert.ok(storage.keys().length <= 101);
  assert.ok(storage.getItem("sqratch:lesson-resume:ns-129"), "recent entries survive");
  assert.equal(storage.getItem("sqratch:lesson-resume:ns-0"), null, "the oldest is pruned");
});

test("the lesson route never lists a private course's outline to a viewer without access", () => {
  const route = readFileSync("src/app/api/public/experience/[experienceSlug]/lessons/[lessonId]/route.ts", "utf8");
  assert.match(route, /lessons: canAccess \? lesson\.course\.lessons : \[\]/);
});
