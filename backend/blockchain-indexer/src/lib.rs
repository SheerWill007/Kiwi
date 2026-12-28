//! Looks for payments and approvals of the accounts that are connected to this server.
//!
//! It only reads public data, never needs a key, and the wallet works without it.

mod events;
mod follower;
mod native;
mod store;

pub use follower::{Follower, IndexError};
