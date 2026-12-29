import assert from "node:assert/strict";
import test from "node:test";
import {
  customerProfileImageFileName,
  detectCustomerProfileImageType
} from "../customer-profile-images.js";

test("profile image media types must match their file signatures", () => {
  const samples = [
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x00])],
    ["image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["image/webp", Buffer.from("RIFF0000WEBP")]
  ];

  for (const [type, image] of samples) {
    assert.equal(detectCustomerProfileImageType(image, type), type);
    assert.equal(detectCustomerProfileImageType(image, "image/gif"), null);
  }
  assert.equal(detectCustomerProfileImageType(Buffer.from("not an image"), "image/png"), null);
  assert.equal(detectCustomerProfileImageType(null, "image/png"), null);
});

test("profile image filenames are stable, opaque, and preserve the validated type", () => {
  const jpg = customerProfileImageFileName("customer-uid", "image/jpeg");
  assert.equal(jpg, customerProfileImageFileName("customer-uid", "image/jpeg"));
  assert.notEqual(jpg, customerProfileImageFileName("another-uid", "image/jpeg"));
  assert.match(jpg, /^[a-f0-9]{64}\.jpg$/);
  assert.match(customerProfileImageFileName("customer-uid", "image/png"), /\.png$/);
  assert.match(customerProfileImageFileName("customer-uid", "image/webp"), /\.webp$/);
});
