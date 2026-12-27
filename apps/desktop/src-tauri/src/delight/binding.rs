use std::sync::mpsc;

pub(super) struct Binding {
    id: String,
    state: State,
}

enum State {
    Waiting(mpsc::Sender<bool>),
    Replied(bool),
    Bound,
    Closed,
}

impl Binding {
    pub(super) fn reserve() -> (Self, String, mpsc::Receiver<bool>) {
        let id = hex::encode(rand::random::<[u8; 16]>());
        let (tx, rx) = mpsc::channel();
        let binding = Self {
            id: id.clone(),
            state: State::Waiting(tx),
        };
        (binding, id, rx)
    }

    pub(super) fn matches(&self, id: &str) -> bool {
        self.id == id
    }

    pub(super) fn bound(&self) -> bool {
        matches!(self.state, State::Bound)
    }

    pub(super) fn reply(&mut self, id: &str, success: bool) -> bool {
        if !self.matches(id) {
            return false;
        }
        let State::Waiting(sender) = &self.state else {
            return false;
        };
        if sender.send(success).is_err() {
            self.state = State::Closed;
            return false;
        }
        self.state = State::Replied(success);
        true
    }

    pub(super) fn complete(&mut self, id: &str, confirmed: bool) -> Option<bool> {
        if !self.matches(id) || matches!(self.state, State::Bound | State::Closed) {
            return None;
        }
        let bound = confirmed && matches!(self.state, State::Replied(true));
        self.state = if bound { State::Bound } else { State::Closed };
        Some(bound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_attempt_cannot_complete_a_new_tab_with_the_same_label() {
        let (_, old, _) = Binding::reserve();
        let (mut binding, id, rx) = Binding::reserve();
        assert!(!binding.reply(&old, true));
        assert_eq!(binding.complete(&old, true), None);
        assert!(!binding.bound());
        assert!(binding.reply(&id, true));
        assert!(!binding.reply(&id, false));
        assert!(rx.try_recv().unwrap());
        assert_eq!(binding.complete(&id, true), Some(true));
        assert_eq!(binding.complete(&id, false), None);
        assert!(binding.bound());
    }

    #[test]
    fn missing_late_and_negative_replies_do_not_confirm_a_tab() {
        let (mut pending, id, _rx) = Binding::reserve();
        assert_eq!(pending.complete(&id, true), Some(false));
        assert!(!pending.reply(&id, true));
        let (mut expired, id, rx) = Binding::reserve();
        drop(rx);
        assert!(!expired.reply(&id, true));
        assert!(!expired.bound());
        let (mut refused, id, rx) = Binding::reserve();
        assert!(refused.reply(&id, false));
        assert!(!rx.try_recv().unwrap());
        assert_eq!(refused.complete(&id, false), Some(false));
        assert!(!refused.bound());
    }
}
