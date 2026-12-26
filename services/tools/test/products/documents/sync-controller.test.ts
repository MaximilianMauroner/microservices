import { EditorState } from "@tiptap/pm/state";
import { Schema } from "prosemirror-model";
import type { EditorView } from "@tiptap/pm/view";
import { Step } from "@tiptap/pm/transform";
import { collab, getVersion, sendableSteps } from "prosemirror-collab";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSyncController, receiveUpdate } from "../../../products/documents/sync-controller.js";
import { ShareError, type SubmitSteps, type SyncUpdate } from "../../../products/documents/types.js";

const schema = new Schema({ nodes: {
  doc: { content: "codeBlock" }, codeBlock: { content: "text*" }, text: {},
} });
const document = { token: "test", filename: "test.md", format: "markdown" as const, pinned: false, createdAt: 0, updatedAt: 0, expiresAt: 1000 };
function client(id: string) {
  const view = {
    state: EditorState.create({ schema, doc: schema.node("doc", null, [schema.node("codeBlock", null, [schema.text("text")])]), plugins: [collab({ clientID: id })] }),
    dispatch(transaction: Parameters<EditorState["apply"]>[0]) { this.state = this.state.apply(transaction); },
  };
  return view as EditorView;
}
function server() {
  const steps: unknown[] = [];
  const clientIds: string[] = [];
  let doc = client("server").state.doc;
  const pull = (version: number): SyncUpdate => ({ document, steps: steps.slice(version), clientIds: clientIds.slice(version), version: steps.length, presence: [], checkpoints: [] });
  const submit = (body: SubmitSteps) => {
    if (body.version === steps.length) {
      for (const json of body.steps) {
        doc = Step.fromJSON(schema, json).apply(doc).doc!;
        steps.push(json);
        clientIds.push(body.clientId);
      }
    }
    return pull(body.version);
  };
  return { pull, submit, text: () => doc.textContent, count: () => steps.length };
}
const pending = (view: EditorView): SubmitSteps => {
  const value = sendableSteps(view.state)!;
  return { version: value.version, clientId: String(value.clientID), steps: value.steps.map((step) => step.toJSON()) };
};
function edit(view: EditorView, text: string) { view.dispatch(view.state.tr.insertText(text, 1)); }
const forever = () => new Promise<SyncUpdate>(() => {});
afterEach(() => vi.useRealTimers());

describe("document synchronization", () => {
  it("rebases real concurrent ProseMirror edits and consumes overlapping responses once", () => {
    const a = client("a"), b = client("b"), remote = server();
    edit(a, "A"); edit(b, "B");
    const ack = remote.submit(pending(a));
    receiveUpdate(a, ack);
    receiveUpdate(b, remote.submit(pending(b)));
    receiveUpdate(b, remote.submit(pending(b)));
    receiveUpdate(a, remote.pull(getVersion(a.state)));
    receiveUpdate(a, ack);
    expect(a.state.doc.textContent).toBe(remote.text());
    expect(b.state.doc.textContent).toBe(remote.text());
    expect(remote.text()).toContain("A");
    expect(remote.text()).toContain("B");
    expect(sendableSteps(a.state)).toBeNull();
    expect(sendableSteps(b.state)).toBeNull();
    expect(getVersion(a.state)).toBe(2);
  });

  it("retries a lost acknowledgement without duplicating the accepted edit", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    const errors = vi.fn(), recovered = vi.fn();
    edit(view, "A");
    let lost = true;
    const submit = vi.fn(async (body: SubmitSteps) => {
      const update = remote.submit(body);
      if (lost) { lost = false; throw new Error("connection lost after commit"); }
      return update;
    });
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error: errors, recovered });
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveBeenCalledOnce();
    expect(sendableSteps(view.state)).not.toBeNull();
    edit(view, "B");
    controller.changed();
    await vi.advanceTimersByTimeAsync(510);
    expect(remote.count()).toBe(2);
    expect(remote.text()).toBe("BAtext");
    expect(view.state.doc.textContent).toBe(remote.text());
    expect(sendableSteps(view.state)).toBeNull();
    expect(recovered).toHaveBeenCalled();
    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps newer presence and checkpoints when a save answer for the same version arrives late", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    edit(view, "A");
    let finishSave!: () => void;
    const submit = vi.fn(async (body: SubmitSteps) => {
      const answer = remote.submit(body);
      return new Promise<SyncUpdate>(resolve => { finishSave = () => resolve(answer); });
    });
    const newer = { presence: [{ name: "Guest" }], checkpoints: [{ _id: "new" }] } as unknown as Pick<SyncUpdate, "presence" | "checkpoints">;
    let finishPoll!: () => void;
    const pull = vi.fn().mockImplementationOnce(() => new Promise<SyncUpdate>(resolve => { finishPoll = () => resolve({ ...remote.pull(0), ...newer }); }))
      .mockImplementation(forever);
    const update = vi.fn(), recovered = vi.fn();
    const controller = createSyncController(view, { pull, submit }, { update, error: vi.fn(), recovered });
    try {
      await vi.advanceTimersByTimeAsync(0);
      finishPoll();
      await vi.advanceTimersByTimeAsync(0);
      expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ version: 1, ...newer }));
      finishSave();
      await vi.advanceTimersByTimeAsync(0);
      expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ version: 1, ...newer }));
      expect(update).toHaveBeenCalledOnce();
      expect(sendableSteps(view.state)).toBeNull();
      expect(view.state.doc.textContent).toBe(remote.text());
    } finally { controller.destroy(); }
  });

  it("keeps a save failure visible through a successful read until local edits are acknowledged", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    edit(view, "A");
    let finishRead!: (update: SyncUpdate) => void;
    const recovered = vi.fn(), error = vi.fn();
    const submit = vi.fn().mockRejectedValueOnce(new Error("writes unavailable"))
      .mockImplementation(async (body: SubmitSteps) => remote.submit(body));
    const pull = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }))
      .mockImplementation(forever);
    const controller = createSyncController(view, { pull, submit }, { update: vi.fn(), error, recovered });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(error).toHaveBeenCalledOnce();
      finishRead(remote.pull(0));
      await Promise.resolve();
      expect(recovered).not.toHaveBeenCalled();
      expect(view.state.doc.textContent).toBe("Atext");
      expect(sendableSteps(view.state)).not.toBeNull();
      await vi.advanceTimersByTimeAsync(499);
      expect(submit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sendableSteps(view.state)).toBeNull();
      expect(recovered).toHaveBeenCalledOnce();
    } finally { controller.destroy(); }
  });

  it("recovers acknowledged saves during continuous typing and resets later failure backoff", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    edit(view, "A");
    let finishRetry!: () => void;
    const recovered = vi.fn(), error = vi.fn();
    const submit = vi.fn()
      .mockRejectedValueOnce(new Error("first outage"))
      .mockImplementationOnce(async (body: SubmitSteps) => {
        const update = remote.submit(body);
        return new Promise<SyncUpdate>(resolve => { finishRetry = () => resolve(update); });
      })
      .mockRejectedValueOnce(new Error("second outage"))
      .mockImplementation(async (body: SubmitSteps) => remote.submit(body));
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error, recovered });
    try {
      await vi.advanceTimersByTimeAsync(500);
      expect(submit).toHaveBeenCalledTimes(2);
      edit(view, "B");
      controller.changed();
      finishRetry();
      await vi.advanceTimersByTimeAsync(0);
      expect(recovered).toHaveBeenCalledOnce();
      expect(sendableSteps(view.state)).not.toBeNull();
      expect(submit).toHaveBeenCalledTimes(3);
      expect(error).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(499);
      expect(submit).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(submit).toHaveBeenCalledTimes(4);
      expect(sendableSteps(view.state)).toBeNull();
      expect(remote.text()).toBe("BAtext");
    } finally { controller.destroy(); }
  });

  it("preserves local source on terminal history loss and stops retries", async () => {
    vi.useFakeTimers();
    const view = client("a");
    edit(view, "keep me ");
    const error = vi.fn();
    const submit = vi.fn(async () => { throw new ShareError("HISTORY_UNAVAILABLE", "history removed"); });
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error, recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(submit).toHaveBeenCalledOnce();
    expect(view.state.doc.textContent).toBe("keep me text");
    expect(sendableSteps(view.state)).not.toBeNull();
    expect(error).toHaveBeenCalledOnce();
    controller.destroy();
  });

  it("can consume an own-step poll before the matching POST response", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    edit(view, "A");
    let finishPost!: (update: SyncUpdate) => void;
    let finishPoll!: (update: SyncUpdate) => void;
    let response!: SyncUpdate;
    const controller = createSyncController(view, {
      pull: () => new Promise((resolve) => { finishPoll = resolve; }),
      submit: async (body) => { response = remote.submit(body); return new Promise((resolve) => { finishPost = resolve; }); },
    }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    finishPoll(remote.pull(0));
    await Promise.resolve();
    expect(sendableSteps(view.state)).toBeNull();
    finishPost(response);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.state.doc.textContent).toBe("Atext");
    expect(getVersion(view.state)).toBe(1);
    expect(remote.count()).toBe(1);
    controller.destroy();
  });
  it("backs off failed saves up to thirty seconds and cancels retries on destroy", async () => {
    vi.useFakeTimers();
    const view = client("a");
    edit(view, "A");
    const submit = vi.fn(async () => { throw new Error("offline"); });
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(submit).toHaveBeenCalledTimes(1);
    let attempts = 1;
    for (const delay of [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(submit).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      attempts += 1;
      expect(submit).toHaveBeenCalledTimes(attempts);
    }
    controller.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(submit).toHaveBeenCalledTimes(attempts);
    expect(view.state.doc.textContent).toBe("Atext");
  });

  it("ignores a canceled hidden-tab poll after focus starts a fresh poll", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server();
    let finishOld!: (update: SyncUpdate) => void;
    const pull = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; })).mockImplementation(forever);
    const update = vi.fn();
    const controller = createSyncController(view, { pull, submit: async () => remote.pull(0) }, { update, error: vi.fn(), recovered: vi.fn() });
    controller.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pull).toHaveBeenCalledTimes(1);
    controller.resume();
    expect(pull).toHaveBeenCalledTimes(2);
    finishOld(remote.pull(0));
    await vi.advanceTimersByTimeAsync(1000);
    expect(update).not.toHaveBeenCalled();
    expect(pull).toHaveBeenCalledTimes(2);
    controller.destroy();
  });
});

describe("reconnecting", () => {
  const offline = () => new TypeError("Failed to fetch");
  /** A transport that behaves like fetch: it fails while down, hangs while stalled and honours abort. */
  function network(remote: ReturnType<typeof server>) {
    const state = { mode: "up" as "up" | "down" | "stalled", active: 0, peak: 0 };
    const hang = (signal: AbortSignal) => new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const pull = vi.fn(async (version: number, signal: AbortSignal, wait: boolean) => {
      if (state.mode === "down") throw offline();
      if (state.mode === "stalled") return hang(signal);
      const update = remote.pull(version);
      return update.steps.length || !wait ? update : hang(signal);
    });
    const submit = vi.fn(async (body: SubmitSteps, signal: AbortSignal) => {
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      try {
        await Promise.resolve();
        if (state.mode === "down") throw offline();
        if (state.mode === "stalled") return await hang(signal);
        return remote.submit(body);
      } finally { state.active -= 1; }
    });
    return { state, pull, submit, requests: () => pull.mock.calls.length + submit.mock.calls.length };
  }
  function connect(view: EditorView, net: ReturnType<typeof network>) {
    const callbacks = { update: vi.fn(), error: vi.fn(), recovered: vi.fn() };
    return { controller: createSyncController(view, net, callbacks), ...callbacks };
  }

  it("saves with one request as soon as the network returns after a long outage", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server(), net = network(remote);
    net.state.mode = "down";
    edit(view, "A");
    const { controller, recovered } = connect(view, net);
    await vi.advanceTimersByTimeAsync(60_000);
    const submits = net.submit.mock.calls.length, pulls = net.pull.mock.calls.length;
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(remote.text()).toBe("Atext");
    expect(sendableSteps(view.state)).toBeNull();
    expect(recovered).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.submit).toHaveBeenCalledTimes(submits + 1);
    expect(net.pull.mock.calls.length - pulls).toBeLessThanOrEqual(3);
    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to growing delays when the server is still unreachable", async () => {
    vi.useFakeTimers();
    const view = client("a"), net = network(server());
    edit(view, "A");
    net.state.mode = "down";
    const controller = createSyncController(view, { pull: forever, submit: net.submit }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(60_000);
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    let attempts = net.submit.mock.calls.length;
    for (const delay of [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(net.submit).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(net.submit).toHaveBeenCalledTimes(++attempts);
    }
    controller.destroy();
  });

  it("limits a flapping connection and still reconnects after the last event", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server(), net = network(remote);
    net.state.mode = "down";
    edit(view, "A");
    const { controller } = connect(view, net);
    await vi.advanceTimersByTimeAsync(60_000);
    const before = net.requests();
    for (let i = 0; i < 600; i++) {
      controller.online();
      await vi.advanceTimersByTimeAsync(100);
    }
    // 600 events in a minute allow at most 13 reconnects, each with a few backed-off attempts.
    expect(net.requests() - before).toBeLessThanOrEqual(13 * 8);
    expect(net.state.peak).toBe(1);
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(5000);
    expect(remote.text()).toBe("Atext");
    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not shorten the backoff for server errors without an online event", async () => {
    vi.useFakeTimers();
    const view = client("a");
    edit(view, "A");
    const submit = vi.fn(async () => { throw new Error("The document service could not be reached."); });
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(31_500);
    const attempts = submit.mock.calls.length;
    for (let i = 0; i < 29; i++) { edit(view, "x"); controller.changed(); await vi.advanceTimersByTimeAsync(1000); }
    expect(submit).toHaveBeenCalledTimes(attempts);
    controller.destroy();
  });

  it("replaces a save and a poll that hang on the dead connection without overlapping them", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server(), net = network(remote);
    net.state.mode = "stalled";
    edit(view, "A");
    const { controller, error } = connect(view, net);
    await vi.advanceTimersByTimeAsync(0);
    edit(view, "B");
    controller.changed();
    expect(net.submit).toHaveBeenCalledTimes(1);
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(net.submit).toHaveBeenCalledTimes(2);
    expect(net.state.peak).toBe(1);
    expect(remote.text()).toBe("BAtext");
    expect(remote.count()).toBe(2);
    expect(error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    const unfinished = net.pull.mock.calls.filter(([, signal]) => !signal.aborted);
    expect(unfinished.at(-1)?.[2]).toBe(true);
    expect(unfinished.filter(([, , wait]) => wait)).toHaveLength(1);
    controller.destroy();
  });

  it("does not duplicate a save the server accepted before the connection died", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server(), net = network(remote);
    let first = true;
    const submit = (body: SubmitSteps, signal: AbortSignal) => {
      if (!first) return net.submit(body, signal);
      first = false;
      remote.submit(body);
      net.state.mode = "stalled";
      return net.submit(body, signal);
    };
    edit(view, "A");
    const controller = createSyncController(view, { pull: forever, submit }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    edit(view, "B");
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(10);
    expect(remote.text()).toBe("BAtext");
    expect(remote.count()).toBe(2);
    expect(view.state.doc.textContent).toBe(remote.text());
    expect(sendableSteps(view.state)).toBeNull();
    controller.destroy();
  });

  it("saves from a hidden tab without polling and polls once when it is shown", async () => {
    vi.useFakeTimers();
    const view = client("a"), remote = server(), net = network(remote);
    net.state.mode = "down";
    edit(view, "A");
    const { controller } = connect(view, net);
    await vi.advanceTimersByTimeAsync(60_000);
    controller.pause();
    const pulls = net.pull.mock.calls.length;
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(remote.text()).toBe("Atext");
    expect(net.pull).toHaveBeenCalledTimes(pulls);
    controller.resume();
    expect(net.pull).toHaveBeenCalledTimes(pulls + 1);
    controller.destroy();
  });

  it("tries once when a hidden tab is shown and otherwise keeps its backoff", async () => {
    vi.useFakeTimers();
    const view = client("a"), net = network(server());
    net.state.mode = "down";
    edit(view, "A");
    const { controller } = connect(view, net);
    await vi.advanceTimersByTimeAsync(120_000);
    controller.pause();
    await vi.advanceTimersByTimeAsync(5000);
    const attempts = net.submit.mock.calls.length;
    controller.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(net.submit).toHaveBeenCalledTimes(attempts + 1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(net.submit).toHaveBeenCalledTimes(attempts + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(net.submit).toHaveBeenCalledTimes(attempts + 2);
    controller.destroy();
  });

  it("stays stopped after a terminal failure or destroy, also with a reconnect waiting", async () => {
    vi.useFakeTimers();
    const terminal = client("a");
    edit(terminal, "A");
    const pull = vi.fn(forever);
    const submit = vi.fn(async () => { throw new ShareError("DOCUMENT_UNAVAILABLE", "gone"); });
    const stopped = createSyncController(terminal, { pull, submit }, { update: vi.fn(), error: vi.fn(), recovered: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    stopped.online();
    stopped.resume();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(pull).toHaveBeenCalledTimes(1);

    const view = client("b"), net = network(server());
    net.state.mode = "down";
    edit(view, "B");
    const { controller } = connect(view, net);
    controller.online();
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    const requests = net.requests();
    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);
    controller.online();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.requests()).toBe(requests);
  });

  it("sends a large offline batch in order and merges a colleague's edits", async () => {
    vi.useFakeTimers();
    const a = client("a"), b = client("b"), remote = server(), net = network(remote);
    const first = connect(a, net);
    await vi.advanceTimersByTimeAsync(100);
    net.state.mode = "down";
    let expected = "text";
    for (let i = 0; i < 2500; i++) { const letter = String.fromCharCode(97 + i % 26); edit(a, letter); expected = letter + expected; }
    first.controller.changed();
    b.dispatch(b.state.tr.insertText("!", 5));
    receiveUpdate(b, remote.submit(pending(b)));
    await vi.advanceTimersByTimeAsync(40_000);
    net.submit.mockClear();
    net.state.mode = "up";
    first.controller.online();
    await vi.advanceTimersByTimeAsync(200);
    expect(remote.text()).toBe(`${expected}!`);
    expect(remote.count()).toBe(2501);
    expect(a.state.doc.textContent).toBe(remote.text());
    expect(net.submit.mock.calls.length).toBeLessThanOrEqual(4);
    receiveUpdate(b, remote.pull(getVersion(b.state)));
    expect(b.state.doc.textContent).toBe(remote.text());
    first.controller.destroy();
  });

  it("clears a viewer's sync error with a request that does not wait for the next change", async () => {
    vi.useFakeTimers();
    const view = client("a"), net = network(server());
    net.state.mode = "down";
    const { controller, error, recovered } = connect(view, net);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(error).toHaveBeenCalled();
    net.state.mode = "up";
    controller.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(recovered).toHaveBeenCalledOnce();
    const pulls = net.pull.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(net.pull).toHaveBeenCalledTimes(pulls + 1);
    expect(net.pull.mock.lastCall?.[2]).toBe(true);
    controller.destroy();
  });
});
