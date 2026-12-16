import { describe, expect, it } from "vitest";
import { formatDownloadSize, summarizeReleaseNotes } from "./updater";

describe("updater helpers", () => {
  it("formats downloaded byte counts cleanly", () => {
    expect(formatDownloadSize(0)).toBe("0 MB");
    expect(formatDownloadSize(512 * 1024)).toBe("512 KB");
    expect(formatDownloadSize(145.6 * 1024 * 1024)).toBe("145.6 MB");
  });

  it("extracts a clean first-line summary from markdown release notes", () => {
    expect(summarizeReleaseNotes(null)).toBeNull();
    expect(summarizeReleaseNotes("   \n  ")).toBeNull();
    expect(summarizeReleaseNotes("## What's new\n- Faster 4K export")).toBe("What's new");
    expect(summarizeReleaseNotes("- Faster VideoToolbox exports on Mac")).toBe(
      "Faster VideoToolbox exports on Mac"
    );
    const long = "A".repeat(150);
    const truncated = summarizeReleaseNotes(long, 50);
    expect(truncated?.length).toBe(50);
    expect(truncated?.endsWith("…")).toBe(true);
  });
});
