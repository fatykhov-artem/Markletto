const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");

const root = join(__dirname, "../..");
const css = readFileSync(join(root, "app/static/css/design-system.css"), "utf8");
const template = readFileSync(join(root, "app/templates/index.html"), "utf8");

test("progress percent conversion clamps and ignores unknown values", async () => {
    const {progressPercent} = await import("../../app/editor/ai/progress.mjs");
    assert.equal(progressPercent(0), 0);
    assert.equal(progressPercent(0.05), 5);
    assert.equal(progressPercent(0.64), 64);
    assert.equal(progressPercent(0.999), 99);
    assert.equal(progressPercent(1), 100);
    assert.equal(progressPercent(1.4), 100);
    assert.equal(progressPercent(-0.2), 0);
    assert.equal(progressPercent(Number.NaN), null);
    assert.equal(progressPercent(Number.POSITIVE_INFINITY), null);
    assert.equal(progressPercent(null), null);
});

test("adaptive progress speeds up for large gaps, slows near the target and softens after 90%", async () => {
    const {advanceProgress} = await import("../../app/editor/ai/progress.mjs");
    const largeGap = advanceProgress(0, 50, 16) - 0;
    const smallGap = advanceProgress(0, 1, 16) - 0;
    assert.ok(largeGap > smallGap, "large gap moves faster than a small gap");

    const far = advanceProgress(45, 50, 16) - 45;
    const near = advanceProgress(49.5, 50, 16) - 49.5;
    assert.ok(far > near, "approach slows near the actual value");

    const beforeSoft = advanceProgress(80, 85, 16) - 80;
    const afterSoft = advanceProgress(90, 95, 16) - 90;
    assert.ok(afterSoft < beforeSoft, "progress above 90% uses a gentler curve");

    for (const [from, to, ms] of [[5, 35, 16], [90, 100, 16], [64, 64, 16], [50, 30, 16], [0, 100, 1000]]) {
        const next = advanceProgress(from, to, ms);
        assert.ok(next >= 0 && next <= 100);
        if (to > from) assert.ok(next >= from && next <= to, `${from}->${to} stays within bounds`);
        else assert.equal(next, from, "progress never moves backwards or above a lower target");
    }
});

test("progress animator eases monotonically and ignores stale frames after reset", async () => {
    const {createProgressAnimator} = await import("../../app/editor/ai/progress.mjs");
    const frames = new Map();
    let frameId = 0;
    let time = 0;
    const seen = [];
    const animator = createProgressAnimator({
        requestFrame: callback => { const id = ++frameId; frames.set(id, callback); return id; },
        cancelFrame: id => frames.delete(id),
        now: () => time,
        onChange: frame => seen.push({...frame}),
    });
    animator.setActive(true);
    animator.setTarget(35);
    assert.equal(animator.state.percent, 0, "target update does not expose a jump");
    let previous = 0;
    for (let i = 0; i < 400 && frames.size; i++) {
        time += 16;
        const batch = [...frames];
        frames.clear();
        for (const [, callback] of batch) callback(time);
        const current = animator.state;
        assert.ok(current.percent >= previous);
        assert.ok(current.percent <= 35);
        previous = current.percent;
    }
    assert.equal(animator.state.percent, 35);
    assert.equal(animator.state.settled, true);
    assert.equal(frames.size, 0);
    assert.ok(seen.every(frame => frame.percent >= 0 && frame.percent <= 35));

    let queued = null;
    let calls = 0;
    const fragile = createProgressAnimator({
        requestFrame: callback => { queued = callback; return 1; },
        cancelFrame: () => {},
        now: () => 0,
        onChange: () => { calls++; },
    });
    fragile.setActive(true);
    fragile.setTarget(50);
    const stale = queued;
    fragile.reset();
    fragile.setTarget(5);
    const callsAfterReset = calls;
    const snapshot = fragile.state;
    stale(1000);
    assert.deepEqual(fragile.state, snapshot, "an old frame callback cannot change a new attempt");
    assert.equal(fragile.state.actual, 5);
    assert.equal(calls, callsAfterReset);
});

test("progress animator snaps immediately when reduced motion is requested and stops on destroy", async () => {
    const {createProgressAnimator, REDUCED_MOTION_QUERY} = await import("../../app/editor/ai/progress.mjs");
    assert.equal(REDUCED_MOTION_QUERY, "(prefers-reduced-motion: reduce)");
    let requests = 0;
    let cancels = 0;
    const seen = [];
    const animator = createProgressAnimator({
        requestFrame: () => { requests++; return 1; },
        cancelFrame: () => { cancels++; },
        reducedMotion: () => true,
        onChange: frame => seen.push(frame),
    });
    animator.setActive(true);
    animator.setTarget(64);
    assert.equal(animator.state.percent, 64);
    assert.equal(animator.state.settled, true);
    assert.equal(requests, 0, "reduced motion does not schedule animation frames");
    animator.setTarget(100);
    assert.equal(animator.state.percent, 100);
    assert.deepEqual(seen.at(-1).percent, 100);

    const running = createProgressAnimator({
        requestFrame: () => { requests++; return 1; },
        cancelFrame: () => { cancels++; },
    });
    running.setActive(true);
    running.setTarget(80);
    running.destroy();
    assert.equal(running.state.active, false);
    assert.ok(cancels >= 1);

    let terminalRequests = 0;
    let terminalChanges = 0;
    const terminal = createProgressAnimator({
        requestFrame: () => { terminalRequests++; return terminalRequests; },
        cancelFrame: () => {},
        onChange: () => { terminalChanges++; },
    });
    terminal.setActive(true);
    terminal.setTarget(50);
    terminal.destroy();
    const settledRequests = terminalRequests;
    const settledChanges = terminalChanges;
    terminal.setActive(true);
    terminal.setTarget(80);
    terminal.snap();
    assert.equal(terminalRequests, settledRequests, "destroyed animator never schedules new frames");
    assert.equal(terminalChanges, settledChanges, "destroyed animator never emits changes");
    assert.equal(terminal.state.active, false);
    assert.equal(terminal.state.actual, 50);
});

test("progress CSS provides subtle activity sheen, indeterminate motion and reduced-motion fallbacks", () => {
    assert.ok(template.includes('id="progress"'));
    assert.ok(template.includes('class="progress-track"'));
    assert.match(css, /\.mk-ui \.ask-ai \.progress-track \{ position: relative;[^}]*overflow: hidden; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.progress-track > span \{[^}]*width: var\(--progress, 0%\);[^}]*background: var\(--ai-blue\);[^}]*overflow: hidden;/s);
    assert.match(css, /\.mk-ui \.ask-ai \.progress-track\.is-active > span::after \{[^}]*linear-gradient\(90deg, transparent, rgb\(255 255 255 \/ \.28\), transparent\);[^}]*animation: ai-progress-sheen/s);
    assert.match(css, /\.mk-ui \.ask-ai \.progress-track\.is-indeterminate > span \{[^}]*animation: ai-progress-indeterminate/s);
    assert.match(css, /@keyframes ai-progress-sheen/);
    assert.match(css, /@keyframes ai-progress-indeterminate/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.ask-ai \* \{ transition: none !important; animation: none !important; \}[^}]*progress-track\.is-active > span::after \{ display: none; \}[^}]*progress-track\.is-indeterminate > span \{ width: 100%; transform: none; opacity: \.55; \}/s);
    assert.ok(css.includes('.mk-ui[data-theme="light"]'));
    assert.match(css, /--ai-blue: #438beb;/);
    assert.ok(!/ai-progress-(?:sheen|indeterminate)[^@]*\.mk-ui\[data-theme/.test(css));
});

test("lifecycle status and percent share a stable single row below the model name", () => {
    const lifecycleStart = template.indexOf('id="lifecycle"');
    const lifecycleEnd = template.indexOf("</section>", lifecycleStart);
    const markup = template.slice(lifecycleStart, lifecycleEnd);
    const modelIndex = markup.indexOf('id="loading-model"');
    const rowIndex = markup.indexOf('class="lifecycle-row"');
    const labelIndex = markup.indexOf('id="loading-label"');
    const percentIndex = markup.indexOf('id="percent"');
    assert.ok(modelIndex >= 0 && rowIndex > modelIndex && labelIndex > rowIndex && percentIndex > labelIndex,
        "model stays above the status row; label precedes percent inside the row");
    assert.match(markup, /<div class="lifecycle-row">\s*<p class="lifecycle-label" id="loading-label">Downloading model…<\/p>\s*<span class="lifecycle-percent" id="percent">0%<\/span>\s*<\/div>/s);

    assert.match(css, /\.mk-ui \.ask-ai \.lifecycle-top \{ display: flex; flex-direction: column; gap: 3px; min-width: 0; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.lifecycle-row \{ display: flex; align-items: center; justify-content: space-between; gap: 14px; min-width: 0; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.lifecycle-model \{ font-size: 15px; font-weight: 600; margin: 0; min-width: 0; overflow-wrap: anywhere; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.lifecycle-label \{ font-size: 13px; color: var\(--ai-muted\); margin: 0; min-width: 0; overflow-wrap: anywhere; \}/);
    assert.match(css, /\.mk-ui \.ask-ai \.lifecycle-percent \{[^}]*flex: 0 0 auto;[^}]*min-width: 5ch;[^}]*text-align: right;[^}]*white-space: nowrap;[^}]*font-variant-numeric: tabular-nums;[^}]*\}/s);
    assert.ok(!css.includes(".lifecycle-label { font-size: 13px; color: var(--ai-muted); margin: 3px 0 0; }"));
});
