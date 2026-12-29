import wasm from '#ride-wasm';
import { initSync } from '../../rust/target/worker/ride.js';

// Workerd receives a precompiled module. Node and Bun read the local build.
initSync({ module: wasm });

export * from '../../rust/target/worker/ride.js';
