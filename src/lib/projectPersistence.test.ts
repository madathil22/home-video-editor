import { describe, expect, it, vi } from "vitest";
import { emptyProject, type MediaItem } from "@/types/project";
import {
  clearRecentProjects,
  clearRecoverySnapshot,
  confirmDiscardUnsavedChanges,
  formatRelativeTimestamp,
  loadRecentProjects,
  loadRecoverySnapshot,
  MAX_RECENT_PROJECTS,
  parentDirFromPath,
  projectNameFromPath,
  recordRecentProject,
  RECOVERY_STORAGE_KEY,
  RECENT_PROJECTS_STORAGE_KEY,
  removeRecentProject,
  saveRecoverySnapshot,
  type StorageLike,
} from "./projectPersistence";

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const sampleMedia: MediaItem = {
  id: "m1",
  path: "D:\\Videos\\clip1.mp4",
  fileName: "clip1.mp4",
  kind: "video",
  proxyPath: null,
  thumbnailPath: null,
  duration: 12.5,
  width: 3840,
  height: 2160,
  fps: 30,
  hasAudio: true,
  rotation: 0,
  videoCodec: "h264",
  creationTime: null,
};

describe("auto-save recovery", () => {
  it("skips saving an empty untitled project", () => {
    const storage = memoryStorage();
    expect(saveRecoverySnapshot(emptyProject(), null, storage)).toBe(false);
    expect(loadRecoverySnapshot(storage)).toBeNull();
  });

  it("saves, loads, and clears a dirty project snapshot", () => {
    const storage = memoryStorage();
    const project = {
      ...emptyProject(),
      media: [sampleMedia],
      timeline: [
        {
          id: "c1",
          mediaId: "m1",
          inPoint: 1,
          outPoint: 10,
          muted: false,
          volume: 1,
          rotation: 0 as const,
          speed: 1 as const,
        },
      ],
    };

    const ok = saveRecoverySnapshot(
      project,
      "D:\\Trips\\yellowstone.hveproj",
      storage,
      "2026-07-15T12:00:00.000Z"
    );
    expect(ok).toBe(true);

    const loaded = loadRecoverySnapshot(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.projectPath).toBe("D:\\Trips\\yellowstone.hveproj");
    expect(loaded?.savedAt).toBe("2026-07-15T12:00:00.000Z");
    expect(loaded?.project.timeline).toHaveLength(1);

    clearRecoverySnapshot(storage);
    expect(loadRecoverySnapshot(storage)).toBeNull();
  });

  it("returns null gracefully when storage contains corrupt or outdated JSON", () => {
    const storage = memoryStorage();
    storage.setItem(RECOVERY_STORAGE_KEY, "{not valid json");
    expect(loadRecoverySnapshot(storage)).toBeNull();

    storage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify({ version: 99, project: {} }));
    expect(loadRecoverySnapshot(storage)).toBeNull();

    storage.setItem(
      RECOVERY_STORAGE_KEY,
      JSON.stringify({ version: 1, savedAt: "2026-01-01", projectPath: null, project: { nope: 1 } })
    );
    expect(loadRecoverySnapshot(storage)).toBeNull();
  });

  it("handles storage write failures without throwing", () => {
    const failingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    const project = { ...emptyProject(), media: [sampleMedia] };
    expect(saveRecoverySnapshot(project, null, failingStorage)).toBe(false);
  });
});

describe("recent projects", () => {
  it("records projects most-recent-first and deduplicates case-insensitively across slashes", () => {
    const storage = memoryStorage();
    recordRecentProject(
      { path: "D:\\Trips\\Alaska.hveproj", clipCount: 4, openedAt: "2026-07-01T10:00:00Z" },
      storage
    );
    recordRecentProject(
      { path: "D:\\Trips\\Hawaii.hveproj", clipCount: 9, openedAt: "2026-07-02T10:00:00Z" },
      storage
    );
    const updated = recordRecentProject(
      { path: "d:/trips/alaska.hveproj", clipCount: 6, openedAt: "2026-07-03T10:00:00Z" },
      storage
    );

    expect(updated).toHaveLength(2);
    expect(updated[0].name).toBe("alaska.hveproj");
    expect(updated[0].clipCount).toBe(6);
    expect(updated[1].name).toBe("Hawaii.hveproj");
  });

  it("caps recent projects to MAX_RECENT_PROJECTS", () => {
    const storage = memoryStorage();
    for (let i = 0; i < MAX_RECENT_PROJECTS + 4; i++) {
      recordRecentProject({ path: `D:\\Trips\\trip-${i}.hveproj`, clipCount: i }, storage);
    }
    const list = loadRecentProjects(storage);
    expect(list).toHaveLength(MAX_RECENT_PROJECTS);
    expect(list[0].name).toBe(`trip-${MAX_RECENT_PROJECTS + 3}.hveproj`);
  });

  it("removes individual entries and clears all", () => {
    const storage = memoryStorage();
    recordRecentProject({ path: "D:\\a.hveproj", clipCount: 1 }, storage);
    recordRecentProject({ path: "D:\\b.hveproj", clipCount: 2 }, storage);

    const afterRemove = removeRecentProject("d:/a.hveproj", storage);
    expect(afterRemove.map((r) => r.name)).toEqual(["b.hveproj"]);

    clearRecentProjects(storage);
    expect(loadRecentProjects(storage)).toEqual([]);
  });

  it("recovers cleanly from corrupt recent-projects storage", () => {
    const storage = memoryStorage();
    storage.setItem(RECENT_PROJECTS_STORAGE_KEY, "bad-json");
    expect(loadRecentProjects(storage)).toEqual([]);
  });
});

describe("path & time formatting helpers", () => {
  it("extracts project name and parent dir for Windows and POSIX paths", () => {
    expect(projectNameFromPath("D:\\Videos\\Summer\\trip.hveproj")).toBe("trip.hveproj");
    expect(parentDirFromPath("D:\\Videos\\Summer\\trip.hveproj")).toBe("D:\\Videos\\Summer");
    expect(projectNameFromPath("/Users/alex/Movies/vlog.hveproj")).toBe("vlog.hveproj");
    expect(parentDirFromPath("/Users/alex/Movies/vlog.hveproj")).toBe("/Users/alex/Movies");
  });

  it("formats relative timestamps cleanly", () => {
    const now = Date.parse("2026-07-15T12:30:00.000Z");
    expect(formatRelativeTimestamp("2026-07-15T12:29:45.000Z", now)).toBe("just now");
    expect(formatRelativeTimestamp("2026-07-15T12:25:00.000Z", now)).toBe("5m ago");
    expect(formatRelativeTimestamp("2026-07-15T09:30:00.000Z", now)).toBe("3h ago");
    expect(formatRelativeTimestamp("2026-07-13T12:30:00.000Z", now)).toBe("2d ago");
  });
});

describe("confirmDiscardUnsavedChanges", () => {
  it("delegates to the provided confirm function", async () => {
    const mockConfirm = vi.fn(async () => false);
    const result = await confirmDiscardUnsavedChanges(mockConfirm, "close without saving");
    expect(result).toBe(false);
    expect(mockConfirm).toHaveBeenCalledOnce();
  });

  it("falls back cleanly if the confirm function throws in non-Tauri env", async () => {
    const throwingConfirm = vi.fn(async () => {
      throw new Error("Tauri runtime unavailable");
    });
    const result = await confirmDiscardUnsavedChanges(throwingConfirm);
    expect(result).toBe(true);
  });
});
