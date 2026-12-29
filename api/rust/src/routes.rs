//! Shared D1 route storage, provider imports and GPX geometry. The Worker,
//! monitoring jobs and MCP adapters all use the same route store.
use crate::bridge::*;
use js_sys::{Array, JSON};
use wasm_bindgen::prelude::*;
pub(crate) mod geometry;
mod gpx;
mod import;
mod store;
