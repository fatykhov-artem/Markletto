export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const SOFT_PROGRESS_THRESHOLD = 90;

const MAX_FRAME_MS = 60;
const FIRST_FRAME_MS = 16;
const SNAP_GAP = 0.1;

export function progressPercent(progress) {
    if (!Number.isFinite(progress)) return null;
    return Math.max(0, Math.min(100, Math.floor(progress * 100)));
}

// Moves a displayed percentage toward the confirmed actual percentage without
// ever passing it. The time constant shrinks for larger gaps so jumps catch up
// quickly, then approaches slowly near the target. Above 90% the motion becomes
// softer instead of rushing the last few percent.
export function advanceProgress(displayed, actual, elapsedMs) {
    const target = Number.isFinite(actual) ? Math.max(0, Math.min(100, actual)) : 0;
    const from = Number.isFinite(displayed) ? Math.max(0, Math.min(100, displayed)) : 0;
    if (target <= from || !(elapsedMs > 0)) return from;
    const gap = target - from;
    const dt = Math.min(elapsedMs, MAX_FRAME_MS) / 1000;
    const gapFactor = Math.min(1, gap / 20);
    let tau = 0.65 - 0.45 * gapFactor;
    if (from >= SOFT_PROGRESS_THRESHOLD) tau *= 1.5;
    let next = from + gap * (1 - Math.exp(-dt / tau));
    if (target - next <= SNAP_GAP) next = target;
    return Math.max(from, Math.min(target, next));
}

export function createProgressAnimator({
    requestFrame,
    cancelFrame,
    now = () => (typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now() : Date.now()),
    reducedMotion = () => false,
    onChange = () => {},
} = {}) {
    const scheduleFrame = typeof requestFrame === "function"
        ? requestFrame
        : callback => setTimeout(() => callback(now()), FIRST_FRAME_MS);
    const unscheduleFrame = typeof cancelFrame === "function"
        ? cancelFrame
        : handle => clearTimeout(handle);
    const clock = typeof now === "function" ? now : () => Date.now();

    let actual = 0;
    let displayed = 0;
    let active = false;
    let frame = null;
    let lastTime = null;
    let generation = 0;
    let emittedPercent = null;
    let emittedSettled = null;
    let destroyed = false;

    function snapshot() {
        return {
            actual,
            displayed,
            percent: Math.max(0, Math.min(actual, Math.round(displayed))),
            settled: displayed >= actual - 1e-9,
            active,
        };
    }

    function cancelScheduled() {
        if (frame !== null) {
            try { unscheduleFrame(frame); } catch { /* The frame may already be gone. */ }
            frame = null;
        }
        lastTime = null;
    }

    function emit(force = false) {
        const next = snapshot();
        if (!force && next.percent === emittedPercent && next.settled === emittedSettled) return;
        emittedPercent = next.percent;
        emittedSettled = next.settled;
        onChange(next);
    }

    function snapToTarget() {
        if (destroyed) return;
        cancelScheduled();
        displayed = actual;
        emit();
    }

    function schedule() {
        if (destroyed || frame !== null || !active) return;
        const next = snapshot();
        if (next.settled) return;
        if (reducedMotion()) {
            snapToTarget();
            return;
        }
        const run = generation;
        frame = scheduleFrame(time => {
            frame = null;
            if (run !== generation || !active) return;
            if (reducedMotion()) {
                snapToTarget();
                return;
            }
            const stamp = Number.isFinite(time) ? time : clock();
            const elapsed = lastTime === null ? FIRST_FRAME_MS
                : Math.max(0, Math.min(MAX_FRAME_MS, stamp - lastTime));
            lastTime = stamp;
            displayed = advanceProgress(displayed, actual, elapsed);
            if (actual - displayed <= 1e-9) displayed = actual;
            emit();
            if (displayed < actual) schedule();
        });
    }

    function reset() {
        if (destroyed) return;
        generation++;
        cancelScheduled();
        actual = 0;
        displayed = 0;
        active = false;
        emittedPercent = null;
        emittedSettled = null;
    }

    function setTarget(value) {
        if (destroyed || !Number.isFinite(value)) return;
        const target = Math.max(0, Math.min(100, Math.floor(value)));
        if (target > actual) {
            actual = target;
            if (reducedMotion()) {
                snapToTarget();
                return;
            }
            cancelScheduled();
            emit();
            schedule();
            return;
        }
        emit();
        schedule();
    }

    function setActive(value) {
        if (destroyed) return;
        active = !!value;
        if (!active) {
            cancelScheduled();
            return;
        }
        if (reducedMotion()) {
            snapToTarget();
            return;
        }
        emit();
        schedule();
    }

    function stop() {
        active = false;
        cancelScheduled();
    }

    function destroy() {
        destroyed = true;
        generation++;
        stop();
    }

    return {
        get state() { return snapshot(); },
        reset,
        setTarget,
        setActive,
        stop,
        snap: snapToTarget,
        destroy,
    };
}
