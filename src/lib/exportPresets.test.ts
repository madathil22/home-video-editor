import { describe, expect, it } from "vitest";
import {
  buildDefaultOutputPath,
  estimateExportSizeBytes,
  EXPORT_TARGETS,
  extractDirectory,
  formatEstimatedSize,
  loadSavedExportPrefs,
  matchExportTarget,
  saveExportPrefs,
  type SavedExportPrefs,
} from "./exportPresets";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("exportPresets — file size estimation", () => {
  it("computes byte estimate from duration, video Mbps, and audio kbps", () => {
    // (8,000,000 + 384,000) / 8 * 60 = 62,880,000 bytes
    expect(estimateExportSizeBytes(60, 8, 384)).toBe(62_880_000);
    expect(estimateExportSizeBytes(0, 45, 384)).toBe(0);
    expect(estimateExportSizeBytes(-5, 45, 384)).toBe(0);
  });

  it("formats estimated size cleanly in MB and GB", () => {
    expect(formatEstimatedSize(0, 45, 384)).toBe("—");
    // 5 minutes at 45 Mbps + 384 kbps ≈ 1.58 GB
    expect(formatEstimatedSize(300, 45, 384)).toBe("~1.6 GB");
    // 2 minutes at 14 Mbps + 384 kbps ≈ 206 MB
    expect(formatEstimatedSize(120, 14, 384)).toBe("~206 MB");
  });
});

describe("exportPresets — platform targets", () => {
  it("defines YouTube 4K, YouTube 1080p, and Facebook / Family Share targets", () => {
    expect(EXPORT_TARGETS.map((t) => t.id)).toEqual([
      "youtube-4k",
      "youtube-1080p",
      "facebook-share",
    ]);
    const yt4k = EXPORT_TARGETS[0];
    expect(matchExportTarget(yt4k)).toBe("youtube-4k");
    expect(
      matchExportTarget({
        width: 1920,
        height: 1080,
        bitrateMbps: 8,
        codec: "h264",
        preset: "fast",
      })
    ).toBe("facebook-share");
    expect(
      matchExportTarget({
        width: 2560,
        height: 1440,
        bitrateMbps: 24,
        codec: "h264",
        preset: "balanced",
      })
    ).toBeNull();
  });
});

describe("exportPresets — remembered settings & path helpers", () => {
  it("saves and restores valid export settings", () => {
    const storage = makeMemoryStorage();
    const prefs: SavedExportPrefs = {
      preset: "fast",
      width: 1920,
      height: 1080,
      fps: 60,
      codec: "h264",
      bitrateMbps: 14,
      useNvdec: true,
      lastOutputDir: "D:\\Videos\\Vacations",
    };

    saveExportPrefs(prefs, storage);
    expect(loadSavedExportPrefs(storage)).toEqual(prefs);
  });

  it("ignores corrupt or invalid values in storage", () => {
    const storage = makeMemoryStorage();
    storage.setItem("hve:export-settings:v1", "{not-json");
    expect(loadSavedExportPrefs(storage)).toBeNull();

    storage.setItem(
      "hve:export-settings:v1",
      JSON.stringify({ preset: "turbo", width: -10, codec: "h264", bitrateMbps: 14 })
    );
    expect(loadSavedExportPrefs(storage)).toEqual({ codec: "h264", bitrateMbps: 14 });
  });

  it("extracts parent directories and builds default paths for Windows and POSIX", () => {
    expect(extractDirectory("D:\\Videos\\Trip\\final.mp4")).toBe("D:\\Videos\\Trip");
    expect(extractDirectory("C:\\final.mp4")).toBe("C:\\");
    expect(extractDirectory("/Users/alex/Movies/trip.mp4")).toBe("/Users/alex/Movies");
    expect(extractDirectory("trip.mp4")).toBe("");

    expect(buildDefaultOutputPath("D:\\Videos\\Trip", "home-video.mp4")).toBe(
      "D:\\Videos\\Trip\\home-video.mp4"
    );
    expect(buildDefaultOutputPath("/Users/alex/Movies", "home-video.mp4")).toBe(
      "/Users/alex/Movies/home-video.mp4"
    );
    expect(buildDefaultOutputPath(undefined, "home-video.mp4")).toBe("home-video.mp4");
  });
});
