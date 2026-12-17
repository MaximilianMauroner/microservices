import { expect, it, vi } from "vitest";
import { readWorkouts } from "./workouts.android";

const mocks = vi.hoisted(() => ({ read: vi.fn(), request: vi.fn(), granted: vi.fn() }));
vi.mock("./adapter", () => ({ healthAdapter: { availability: async () => "available" } }));
vi.mock("react-native-health-connect", () => ({
  ExerciseType: { WALKING: 79 }, readRecords: mocks.read, requestPermission: mocks.request, getGrantedPermissions: mocks.granted,
}));

it("waits for consent, follows all session pages and shows each record once", async () => {
  const start = new Date("2026-01-01T10:00:00Z"), end = new Date("2026-01-31T10:00:00Z");
  mocks.granted.mockResolvedValue([]);
  mocks.request.mockResolvedValue([]);
  await expect(readWorkouts(start, end)).rejects.toThrow("permission");
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.request.mockResolvedValue([{ recordType: "ExerciseSession", accessType: "read" }]);
  const record = { exerciseType: 79, startTime: "2026-01-08T10:00:00Z", endTime: "2026-01-08T10:45:00Z", metadata: { id: "abc", dataOrigin: "test.watch" } };
  mocks.read.mockResolvedValueOnce({ records: [record], pageToken: "next" }).mockResolvedValueOnce({ records: [record] });
  await expect(readWorkouts(start, end)).resolves.toEqual([{ id: "abc", name: "Walking", start: record.startTime, source: "test.watch", minutes: 45 }]);
  expect(mocks.read).toHaveBeenLastCalledWith("ExerciseSession", expect.objectContaining({ pageToken: "next" }));
});
