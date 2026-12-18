"use strict";

/**
 * Kit's pipe: the value, passed through each function in turn. A loop where
 * Kit reduces, which an interpreter runs without a callback for every step.
 * Each step is called on its own, as Kit calls it, so its `this` is undefined.
 */
function artemisPipe(init, ...steps) {
    let value = init;
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        value = step(value);
    }
    return value;
}

module.exports = { artemisPipe };
