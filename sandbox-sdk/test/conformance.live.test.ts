// Sandbox SDK's own suite, against the real service: KOOKABOX_API_KEY=... npm run test:live
import { runConformance } from "@opencoredev/sandbox-sdk/testing";
import { describe, vi } from "vitest";
import { kookabox } from "../src/index.js";

vi.setConfig({ hookTimeout: 120_000 });

describe.skipIf(!process.env.KOOKABOX_API_KEY)("KookaBox, live", () => {
  runConformance(() => kookabox(), { live: true, snapshotExpiry: "refused" });
});
