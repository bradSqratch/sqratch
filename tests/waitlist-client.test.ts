import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { submitWaitlist } from "@/lib/waitlist-client";

type Call = { url: string; init?: RequestInit };

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("submitWaitlist", () => {
  test("posts once to the waitlist endpoint with email and source", async () => {
    const { calls, fetcher } = fakeFetch(() => json({ data: {} }, 201));

    await submitWaitlist("a@example.com", "homepage-hero", fetcher);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/public/waitlist");
    assert.equal(calls[0].init?.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
      email: "a@example.com",
      source: "homepage-hero",
    });
  });

  test("resolves when the response is ok", async () => {
    const { fetcher } = fakeFetch(() => json({ message: "already" }, 200));
    await assert.doesNotReject(submitWaitlist("a@example.com", "x", fetcher));
  });

  test("throws the server error message on a non-ok response", async () => {
    const { fetcher } = fakeFetch(() => json({ error: "Invalid email" }, 400));
    await assert.rejects(submitWaitlist("bad", "x", fetcher), {
      message: "Invalid email",
    });
  });

  test("throws the fallback message when the error body has no error", async () => {
    const { fetcher } = fakeFetch(() => json({}, 500));
    await assert.rejects(submitWaitlist("a@example.com", "x", fetcher), {
      message: "Something went wrong. Please try again.",
    });
  });

  test("throws the fallback message when the error body is not JSON", async () => {
    const { fetcher } = fakeFetch(() => new Response("oops", { status: 502 }));
    await assert.rejects(submitWaitlist("a@example.com", "x", fetcher), {
      message: "Something went wrong. Please try again.",
    });
  });

  test("propagates a network rejection", async () => {
    const fetcher = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await assert.rejects(submitWaitlist("a@example.com", "x", fetcher), {
      message: "Failed to fetch",
    });
  });
});

describe("homepage waitlist source", () => {
  const page = readFileSync(
    join(process.cwd(), "src/app/(home)/page.tsx"),
    "utf8"
  );

  test("the explore control is a plain link outside any form", () => {
    const anchor = page.indexOf('href="#how-it-works"');
    assert.ok(anchor > 0, "explore link to #how-it-works exists");
    assert.ok(page.includes('id="how-it-works"'), "target section has the id");

    const lastOpen = page.lastIndexOf("<form", anchor);
    const lastClose = page.lastIndexOf("</form>", anchor);
    assert.ok(lastOpen === -1 || lastClose > lastOpen, "link is not inside a form");

    const linkText = page.slice(anchor, page.indexOf("</a>", anchor));
    assert.ok(!/onSubmit|type="submit"/.test(linkText), "link does not submit");
    assert.ok(linkText.includes("Explore how it works"));
  });

  test("'Join the waitlist' appears exactly once and the form uses submitWaitlist", () => {
    assert.equal(page.split("Join the waitlist").length - 1, 1);
    assert.ok(page.includes("submitWaitlist("));
  });
});
