import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parse as parseDotenv } from "dotenv";
import { loadFirebaseServiceAccount, parseFirebaseServiceAccount } from "../firebase-config.js";

test("parses single-quoted dotenv JSON with escaped private key newlines", () => {
  const json = JSON.stringify({
    type: "service_account",
    project_id: "dotenv-test-project",
    client_email: "firebase-adminsdk@dotenv-test-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n"
  });
  const env = parseDotenv(`FIREBASE_SERVICE_ACCOUNT_JSON='${json}'`);
  const account = parseFirebaseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);

  assert.equal(account.project_id, "dotenv-test-project");
  assert.equal(account.private_key.includes("\n"), true);
});

test("parses service account JSON and restores escaped private key newlines", () => {
  const account = parseFirebaseServiceAccount(JSON.stringify({
    type: "service_account",
    project_id: "test-project",
    client_email: "firebase-adminsdk@test-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\\nexample\\n-----END PRIVATE KEY-----\\n"
  }));

  assert.equal(
    account.private_key,
    "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n"
  );
});

test("strips a JSON BOM and normalizes CRLF private key newlines", () => {
  const account = parseFirebaseServiceAccount(`\uFEFF${JSON.stringify({
    type: "service_account",
    project_id: "bom-test-project",
    client_email: "firebase-adminsdk@bom-test-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\r\nexample\r\n-----END PRIVATE KEY-----\r\n"
  })}`);

  assert.equal(
    account.private_key,
    "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n"
  );
});

test("loads service account JSON from a path relative to the backend directory", () => {
  const account = loadFirebaseServiceAccount({
    serviceAccountPath: "./test/fixtures/service-account.json"
  });

  assert.equal(account.project_id, "path-test-project");
  assert.equal(account.client_email, "firebase-adminsdk@path-test-project.iam.gserviceaccount.com");
});

test("uses the JSON environment value when no service account path is configured", () => {
  const account = loadFirebaseServiceAccount({
    serviceAccountJson: JSON.stringify({
      type: "service_account",
      project_id: "env-test-project",
      client_email: "firebase-adminsdk@env-test-project.iam.gserviceaccount.com",
      private_key: "test-private-key"
    })
  });

  assert.equal(account.project_id, "env-test-project");
});

test("does not fall back to JSON environment credentials when a configured file is unreadable", () => {
  assert.throws(
    () => loadFirebaseServiceAccount({
      serviceAccountPath: "./missing-service-account.json",
      serviceAccountJson: JSON.stringify({
        type: "service_account",
        project_id: "must-not-fallback",
        client_email: "firebase-adminsdk@example.com",
        private_key: "test-private-key"
      })
    }),
    /FIREBASE_SERVICE_ACCOUNT_PATH/
  );
});

test("rejects an empty configured service-account file without falling back", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "skillconnect-firebase-config-"));
  const emptyFile = path.join(directory, "empty-service-account.json");
  writeFileSync(emptyFile, "");
  try {
    assert.throws(
      () => loadFirebaseServiceAccount({
        serviceAccountPath: emptyFile,
        serviceAccountJson: JSON.stringify({
          type: "service_account",
          project_id: "fallback-project",
          client_email: "firebase-adminsdk@fallback-project.iam.gserviceaccount.com",
          private_key: "fallback-key"
        })
      }),
      /FIREBASE_SERVICE_ACCOUNT_PATH points to an empty file/
    );
  } finally {
    unlinkSync(emptyFile);
    rmdirSync(directory);
  }
});

test("rejects invalid or incomplete service account JSON without exposing its contents", () => {
  const credentialMarker = "never-include-this-credential";
  for (const value of [
    `{"private_key":"${credentialMarker}"`,
    JSON.stringify({ type: "service_account", private_key: credentialMarker }),
    ""
  ]) {
    assert.throws(
      () => parseFirebaseServiceAccount(value),
      error => {
        assert.match(error.message, /Firebase service account JSON/);
        assert.equal(error.message.includes(credentialMarker), false);
        return true;
      }
    );
  }
});
