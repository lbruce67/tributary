import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTranscribeFetch, TRANSCRIBE_TIMEOUT_MS, transcribeDispatcher, transcribeOverHttp, transcriptionErrorText } from "../src/jobs/transcribe.js";

function wav(): string {
  const file = path.join(os.tmpdir(), `tr-retry-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`);
  fs.writeFileSync(file, Buffer.from("RIFF"));
  return file;
}

function dropped(): TypeError {
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = Object.assign(new Error("connect ECONNRESET"), { code: "ECONNRESET" });
  return err;
}

test("a dropped transcription connection is tried again and the cause is kept", async () => {
  const file = wav();
  let calls = 0;
  setTranscribeFetch(async () => {
    calls += 1;
    if (calls < 3) throw dropped();
    return new Response(JSON.stringify({ language: "en", segments: [{ start: 0, end: 1, text: "hello" }], words: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const result = await transcribeOverHttp(file);
    assert.equal(calls, 3);
    assert.equal(result.segments?.[0]?.text, "hello");
    assert.match(transcriptionErrorText(dropped()), /fetch failed/);
    assert.match(transcriptionErrorText(dropped()), /ECONNRESET/);
  } finally {
    setTranscribeFetch((...args) => fetch(...args));
    fs.rmSync(file, { force: true });
  }
});

function headersTimeout(): TypeError {
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });
  return err;
}

test("a headers timeout waits the full window once instead of three short attempts", async () => {
  const file = wav();
  let calls = 0;
  let dispatcher: unknown;
  setTranscribeFetch(async (_url, init) => {
    calls += 1;
    dispatcher = (init as { dispatcher?: unknown } | undefined)?.dispatcher;
    throw headersTimeout();
  });
  try {
    await assert.rejects(() => transcribeOverHttp(file), (err: unknown) => {
      assert.match(transcriptionErrorText(err), /UND_ERR_HEADERS_TIMEOUT/);
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(dispatcher, transcribeDispatcher);
    assert.ok(TRANSCRIBE_TIMEOUT_MS >= 60 * 60 * 1000);
  } finally {
    setTranscribeFetch((...args) => fetch(...args));
    fs.rmSync(file, { force: true });
  }
});

test("a transcription server error is not sent again", async () => {
  const file = wav();
  let calls = 0;
  setTranscribeFetch(async () => {
    calls += 1;
    return new Response("nope", { status: 500 });
  });
  try {
    await assert.rejects(() => transcribeOverHttp(file), /answered 500/);
    assert.equal(calls, 1);
  } finally {
    setTranscribeFetch((...args) => fetch(...args));
    fs.rmSync(file, { force: true });
  }
});
