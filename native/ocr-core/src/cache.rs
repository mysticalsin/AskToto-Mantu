//! Bounded result cache. Keys are tile hashes, values are text the caller already holds.

use std::collections::VecDeque;

pub struct Cache<T> {
    slots: VecDeque<(u64, T)>,
    cap: usize,
}

impl<T> Cache<T> {
    pub fn new(cap: usize) -> Self {
        Self { slots: VecDeque::new(), cap: cap.max(1) }
    }

    pub fn get(&self, key: u64) -> Option<&T> {
        self.slots.iter().find(|(slot, _)| *slot == key).map(|(_, value)| value)
    }

    pub fn put(&mut self, key: u64, value: T) {
        if let Some(pos) = self.slots.iter().position(|(slot, _)| *slot == key) {
            self.slots.remove(pos);
        } else if self.slots.len() >= self.cap {
            self.slots.pop_front();
        }
        self.slots.push_back((key, value));
    }
}

pub struct TextCache {
    slots: VecDeque<(String, String)>,
    cap: usize,
}

impl TextCache {
    pub fn new(cap: usize) -> Self {
        Self { slots: VecDeque::new(), cap: cap.max(1) }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.slots.iter().rev().find(|(slot, _)| slot == key).map(|(_, value)| value.as_str())
    }

    pub fn put(&mut self, key: String, value: String) {
        if let Some(pos) = self.slots.iter().position(|(slot, _)| slot == &key) {
            self.slots.remove(pos);
        } else if self.slots.len() >= self.cap {
            self.slots.pop_front();
        }
        self.slots.push_back((key, value));
    }

    pub fn reset(&mut self) {
        self.slots.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_the_oldest_key_and_updates_in_place() {
        let mut cache = TextCache::new(32);
        for index in 0..32 {
            cache.put(format!("k{index}"), format!("v{index}"));
        }
        assert_eq!(cache.get("k0"), Some("v0"));
        assert_eq!(cache.get("missing"), None);
        cache.put("k32".into(), "v32".into());
        assert_eq!(cache.get("k0"), None);
        assert_eq!(cache.get("k1"), Some("v1"));
        cache.put("k1".into(), "fresh".into());
        assert_eq!(cache.get("k1"), Some("fresh"));
        assert_eq!(cache.get("k32"), Some("v32"));
    }
}
