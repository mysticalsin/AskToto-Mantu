//! The on-device TinyASR speech engine as a Node-API addon, loaded by the speech process.
//! `core` holds everything that can be tested without Node; `bindings` only converts values.

#![forbid(unsafe_op_in_unsafe_fn)]

// A test program has no Node to resolve the Node-API symbols, so the bindings stay out of it.
#[cfg(not(test))]
mod bindings;
#[cfg_attr(test, allow(dead_code))]
mod core;
#[cfg(test)]
mod tests;
