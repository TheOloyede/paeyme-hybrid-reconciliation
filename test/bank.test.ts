import assert from "node:assert/strict";
import { test } from "node:test";
import { readAnchorWebhook, signAnchorBody } from "../src/index.ts";
import { bankWebhook } from "./helpers.ts";

test("a signed deposit webhook becomes a payment event in kobo", () => {
  const result = readAnchorWebhook(bankWebhook());
  assert.equal(result.kind, "payment");
  assert.ok(result.kind === "payment");
  assert.equal(result.event.amountKobo, 3_000_000n);
  assert.deepEqual(result.event.virtualAccountRefs, ["VA-1", "synthetic-va-ref"]);
});

test("signatures use the documented format: Base64 of the hex HMAC-SHA1", () => {
  // Digest worked out separately with Python's hmac module.
  const hex = "49a4174d5826e535e648545a5bb5574588baeecd";
  assert.equal(signAnchorBody('{"hello": "world"}', "1234"), Buffer.from(hex).toString("base64"));
});

test("changed, missing and wrongly keyed signatures are refused", () => {
  const good = bankWebhook();
  const changed = { ...good, rawBody: good.rawBody.replace("3000000", "9000000") };
  assert.deepEqual(readAnchorWebhook(changed), { kind: "bad_signature" });
  assert.deepEqual(readAnchorWebhook({ ...good, signature: undefined }), { kind: "bad_signature" });
  assert.deepEqual(readAnchorWebhook({ ...good, secret: "other" }), { kind: "bad_signature" });
});

test("a webhook without details asks for them and is not guessed", () => {
  assert.deepEqual(readAnchorWebhook(bankWebhook({ included: false })), {
    kind: "details_needed",
    providerPaymentId: "synthetic-payin-1",
  });
});

test("only completed naira deposits count", () => {
  assert.equal(readAnchorWebhook(bankWebhook({ status: "PENDING" })).kind, "ignored");
  assert.equal(readAnchorWebhook(bankWebhook({ currency: "USD" })).kind, "ignored");
  assert.equal(readAnchorWebhook(bankWebhook({ type: "nip.transfer.failed" })).kind, "ignored");
});

test("amounts that are not whole kobo above zero are refused", () => {
  for (const kobo of [0, -5, 10.5, "3000000", 2 ** 60]) {
    assert.equal(readAnchorWebhook(bankWebhook({ kobo })).kind, "malformed", String(kobo));
  }
});
