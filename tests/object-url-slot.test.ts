import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createObjectUrlSlot } from "@/lib/object-url-slot";

/** Fake create/revoke that records every URL created and revoked. */
function fakes() {
  let n = 0;
  const created: string[] = [];
  const revoked: string[] = [];
  return {
    created,
    revoked,
    create: (file: Blob) => {
      const url = `blob:${(file as unknown as { name: string }).name}#${++n}`;
      created.push(url);
      return url;
    },
    revoke: (url: string) => {
      revoked.push(url);
    },
  };
}

const file = (name: string) => ({ name }) as unknown as Blob;

describe("createObjectUrlSlot", () => {
  test("replacing the logo revokes only the old logo URL", () => {
    const f = fakes();
    const logo = createObjectUrlSlot(f);
    const cover = createObjectUrlSlot(f);
    const coverUrl = cover.set(file("cover-a"));

    const first = logo.set(file("logo-a"));
    const second = logo.set(file("logo-b"));

    assert.deepEqual(f.revoked, [first]);
    assert.equal(logo.current(), second);
    assert.equal(cover.current(), coverUrl);
    assert.ok(!f.revoked.includes(coverUrl));
  });

  test("cancelling the logo leaves the cover untouched", () => {
    const f = fakes();
    const logo = createObjectUrlSlot(f);
    const cover = createObjectUrlSlot(f);
    const coverUrl = cover.set(file("cover-a"));
    const logoUrl = logo.set(file("logo-a"));

    logo.clear();

    assert.deepEqual(f.revoked, [logoUrl]);
    assert.equal(logo.current(), null);
    assert.equal(cover.current(), coverUrl);
  });

  test("replacing one then cancelling the other keeps the retained URL un-revoked", () => {
    const f = fakes();
    const logo = createObjectUrlSlot(f);
    const cover = createObjectUrlSlot(f);
    logo.set(file("logo-a"));
    const coverUrl = cover.set(file("cover-a"));
    const newLogo = logo.set(file("logo-b"));

    cover.clear();

    assert.ok(!f.revoked.includes(newLogo));
    assert.equal(logo.current(), newLogo);
    assert.equal(f.revoked.filter((url) => url === coverUrl).length, 1);
  });

  test("dispose revokes the current URL exactly once", () => {
    const f = fakes();
    const slot = createObjectUrlSlot(f);
    const url = slot.set(file("a"));

    slot.dispose();
    slot.dispose();

    assert.deepEqual(f.revoked, [url]);
    assert.equal(slot.current(), null);
  });

  test("set after clear creates a new URL without revoking again", () => {
    const f = fakes();
    const slot = createObjectUrlSlot(f);
    const first = slot.set(file("a"));
    slot.clear();
    const second = slot.set(file("b"));

    assert.notEqual(first, second);
    assert.equal(slot.current(), second);
    assert.deepEqual(f.revoked, [first]);
  });

  test("double clear is a no-op", () => {
    const f = fakes();
    const slot = createObjectUrlSlot(f);
    const url = slot.set(file("a"));

    slot.clear();
    slot.clear();

    assert.deepEqual(f.revoked, [url]);
    assert.equal(slot.current(), null);
  });

  test("clear on an empty slot revokes nothing", () => {
    const f = fakes();
    const slot = createObjectUrlSlot(f);

    slot.clear();
    slot.dispose();

    assert.deepEqual(f.revoked, []);
    assert.deepEqual(f.created, []);
  });
});
