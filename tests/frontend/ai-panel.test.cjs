const assert = require("node:assert/strict");
const test = require("node:test");

test("Ask AI panel describes model lifecycle states for visual status and progress", async () => {
    const {describeModelState} = await import("../../app/editor/ai/prompt-panel.mjs");
    const base = {selected: "Qwen2.5-0.5B-Instruct-q4f32_1-MLC", active: null, ready: false, progress: null, error: null};
    assert.deepEqual(describeModelState({...base, ready: true, phase: "ready", active: base.selected}), {
        visual: "ready", name: "Qwen2.5 0.5B Instruct", status: "ready", statusText: "",
        notice: "", progress: null, indeterminate: false, error: false,
    });
    assert.deepEqual(describeModelState({...base, phase: "downloading", progress: 0.64}), {
        visual: "loading", name: "Qwen2.5 0.5B Instruct", status: "loading", statusText: "Loading · 64%",
        notice: "Loading model… 64%", progress: 64, indeterminate: false, error: false,
    });
    assert.deepEqual(describeModelState({...base, phase: "downloading", progress: null}), {
        visual: "loading", name: "Qwen2.5 0.5B Instruct", status: "loading", statusText: "Loading",
        notice: "Loading model…", progress: null, indeterminate: true, error: false,
    });
    assert.deepEqual(describeModelState({...base, phase: "initializing"}), {
        visual: "installing", name: "Qwen2.5 0.5B Instruct", status: "installing", statusText: "Installing",
        notice: "Installing model…", progress: null, indeterminate: true, error: false,
    });
    assert.deepEqual(describeModelState({...base, phase: "initializing"}, {downloadObserved: true}), {
        visual: "installing", name: "Qwen2.5 0.5B Instruct", status: "installing", statusText: "Installing",
        notice: "Installing model…", progress: 100, indeterminate: false, error: false,
    });
    assert.deepEqual(describeModelState({...base, phase: "error", error: "No compatible GPU."}), {
        visual: "error", name: "Qwen2.5 0.5B Instruct", status: "error", statusText: "Unavailable",
        notice: "No compatible GPU.", progress: null, indeterminate: false, error: true,
    });
    assert.deepEqual(describeModelState({...base, phase: "idle"}), {
        visual: "no-model", name: "Qwen2.5 0.5B Instruct", status: "idle", statusText: "",
        notice: "", progress: null, indeterminate: false, error: false,
    });
    assert.equal(describeModelState({
        ...base, phase: "installing", active: "Qwen2.5-1.5B-Instruct-q4f32_1-MLC",
    }).name, "Qwen2.5 0.5B Instruct");
    assert.equal(describeModelState(null).name, "No model selected");
});

test("embedded model catalog labels Install, Use model and Current model", async () => {
    const {catalogAction} = await import("../../app/editor/ai/prompt-panel.mjs");
    assert.deepEqual(catalogAction({state: "no-model", picked: null}), {disabled: true, label: "Install"});
    assert.deepEqual(catalogAction({state: "no-model", picked: "a", cached: false}), {disabled: false, label: "Install"});
    assert.deepEqual(catalogAction({state: "no-model", picked: "a", cached: true}), {disabled: false, label: "Use model"});
    assert.deepEqual(catalogAction({state: "change-model", picked: "a", active: "a", cached: true}),
        {disabled: true, label: "Current model"});
    assert.deepEqual(catalogAction({state: "change-model", picked: "b", active: "a", cached: false}),
        {disabled: false, label: "Install"});
    assert.deepEqual(catalogAction({state: "error", picked: "a", active: null, cached: true, busy: false}),
        {disabled: false, label: "Use model"});
    assert.deepEqual(catalogAction({state: "error", picked: "a", busy: true}), {disabled: true, label: "Install"});
});

test("context measurement stays silent while limit warnings remain visible", async () => {
    const [{contextMessage}, {contextMessages}] = await Promise.all([
        import("../../app/editor/ai/selection-edit.mjs"), import("../../app/editor/ai/context.mjs"),
    ]);
    assert.equal(contextMessage({ready: true, hasTarget: true, budget: null, message: ""}), "");
    assert.equal(contextMessage({
        ready: true, hasTarget: true, budget: {used: 1, limit: 1, issue: "instruction"}, message: "",
    }), contextMessages.instruction);
    assert.equal(contextMessage({
        ready: true, hasTarget: true, budget: {used: 1, limit: 10, issue: null}, message: "Error",
    }), "Error");
    assert.equal(contextMessage({ready: false, hasTarget: true, budget: null, message: ""}),
        "Load a local model to continue.");
});

