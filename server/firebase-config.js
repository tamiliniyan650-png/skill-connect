import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVICE_ACCOUNT_JSON_ERROR =
  "Firebase service account JSON must be valid and include type, project_id, private_key, and client_email.";
const SERVICE_ACCOUNT_FILE_ERROR =
  "FIREBASE_SERVICE_ACCOUNT_PATH does not point to a readable service account JSON file.";
const BACKEND_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseFirebaseServiceAccount(value) {
  if (!hasText(value)) {
    throw new Error(SERVICE_ACCOUNT_JSON_ERROR);
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(value.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(SERVICE_ACCOUNT_JSON_ERROR);
  }

  if (
    !serviceAccount
    || typeof serviceAccount !== "object"
    || Array.isArray(serviceAccount)
    || serviceAccount.type !== "service_account"
    || !hasText(serviceAccount.project_id)
    || !hasText(serviceAccount.client_email)
    || !hasText(serviceAccount.private_key)
  ) {
    throw new Error(SERVICE_ACCOUNT_JSON_ERROR);
  }

  serviceAccount.private_key = serviceAccount.private_key
    .replace(/\\n/g, "\n")
    .replace(/\r\n?/g, "\n");
  return serviceAccount;
}

export function loadFirebaseServiceAccount({ serviceAccountJson, serviceAccountPath } = {}) {
  if (hasText(serviceAccountPath)) {
    let fileContents;
    try {
      fileContents = readFileSync(path.resolve(BACKEND_DIRECTORY, serviceAccountPath.trim()), "utf8");
    } catch {
      throw new Error(SERVICE_ACCOUNT_FILE_ERROR);
    }
    if (!hasText(fileContents)) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT_PATH points to an empty file.");
    }
    return parseFirebaseServiceAccount(fileContents);
  }

  if (hasText(serviceAccountJson)) {
    return parseFirebaseServiceAccount(serviceAccountJson);
  }

  return null;
}
