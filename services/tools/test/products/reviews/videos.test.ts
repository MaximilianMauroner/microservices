// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { join, keepTogether } from "../../../products/reviews/videos.js";

type Fake = HTMLVideoElement & { readyState: number; duration: number; seeking: boolean; ended: boolean };
/** jsdom plays nothing, so the videos only remember what they were told. */
function video(changes: Partial<Fake> = {}, version = true) {
  const element = document.createElement("video") as Fake;
  let paused = true;
  const fields = { readyState: 4, duration: 10, seeking: false, ended: false, currentTime: 0, playbackRate: 1, ...changes };
  for (const [name, value] of Object.entries(fields)) Object.defineProperty(element, name, { value, writable: true, configurable: true });
  Object.defineProperty(element, "paused", { get: () => paused });
  element.play = async () => { paused = false; };
  element.pause = () => { paused = true; };
  element.dataset.src = `/${document.querySelectorAll("video").length}`;
  if (version) element.dataset.version = "";
  document.querySelector("[data-together]")!.append(element);
  return element;
}
beforeEach(() => { document.body.innerHTML = "<div data-together></div>"; });

it("starts a video that loads after the other one has started", async () => {
  const before = video(), after = video({ readyState: 0, duration: NaN });
  join(before);
  before.currentTime = 3;
  await before.play();
  keepTogether(before, "play");
  expect(after.paused).toBe(true);
  Object.assign(after, { readyState: 4, duration: 10 });
  join(after);
  expect([after.currentTime, after.paused]).toEqual([3, false]);
});

it("asks a partner for its place only when that one is there", () => {
  const first = video({ currentTime: 4 }), again = video({ currentTime: 0 });
  join(first);
  first.currentTime = 4;
  const other = video({ currentTime: 0 });
  join(other);
  expect([again.currentTime, other.currentTime]).toEqual([0, 4]);
});

it("follows a small jump and the way back while both stand still", () => {
  const before = video(), after = video();
  join(before); join(after);
  before.currentTime = .15; keepTogether(before, "seeked");
  expect(after.currentTime).toBe(.15);
  before.currentTime = 0; keepTogether(before, "seeked");
  expect(after.currentTime).toBe(0);
});

it("does not go back when several jumps end one after the other", () => {
  const before = video(), after = video();
  before.currentTime = 2; keepTogether(before, "seeked");
  before.currentTime = 6; keepTogether(before, "seeked");
  before.currentTime = 9;
  keepTogether(after, "seeked"); keepTogether(after, "seeked");
  expect([before.currentTime, after.currentTime]).toEqual([9, 6]);
});

it("corrects a video that fell behind, and leaves a shorter one at its end", async () => {
  const before = video(), after = video(), short = video({ duration: 2, currentTime: 2 });
  await before.play(); await after.play();
  before.currentTime = 5; after.currentTime = 4;
  keepTogether(before, "timeupdate");
  expect([after.currentTime, short.currentTime, short.paused]).toEqual([5, 2, true]);
});

it("leaves videos alone that show something else", async () => {
  const one = video({}, false), other = video({}, false);
  await one.play();
  keepTogether(one, "play");
  expect(other.paused).toBe(true);
});

it("stops both at exactly the same moment", async () => {
  const before = video({ currentTime: 3 }), after = video({ currentTime: 2.9 });
  await before.play(); await after.play();
  before.pause();
  keepTogether(before, "pause");
  keepTogether(after, "pause");
  expect([before.currentTime, after.currentTime, after.paused]).toEqual([3, 3, true]);
});
